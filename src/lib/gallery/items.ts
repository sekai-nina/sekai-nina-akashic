import { Prisma } from "@prisma/client";
import { prismaInternal, withClearance, type TransactionClient } from "@/lib/db";
import { classificationFilterSql } from "@/lib/classification";
import { replacedPhotos } from "@/lib/domain/blog-versions";
import { galleryPageSlice, type GalleryFilter } from "@/lib/gallery/filters";
import { isVideoPlaybackConfigured, largeImageKey, signPlaybackUrl } from "@/lib/r2/videos";
import { formatSceneTime, sceneClips } from "@/lib/gallery/scene-clips";
import type { GalleryItem } from "@/app/(main)/gallery/gallery-types";

export const GALLERY_PAGE_SIZE = 40;
/** 「切り抜きだけ」の 1 ページの動画の数 (1 本が平均 15 本ほどの切り抜きに開くので、40 本だと 600 枚を超える) */
export const CLIPS_PAGE_SIZE = 6;

/** ギャラリーの一覧で読む列 */
const GALLERY_SELECT = {
  id: true,
  title: true,
  kind: true,
  thumbnailUrl: true,
  storageKey: true,
  storageProvider: true,
  playbackKey: true,
  canonicalDate: true,
  createdAt: true,
} as const;

interface GalleryRow {
  id: string;
  title: string;
  kind: string;
  thumbnailUrl: string | null;
  storageKey: string | null;
  storageProvider: string | null;
  playbackKey: string | null;
  canonicalDate: Date | null;
  createdAt: Date;
}

interface SceneTaskRow {
  assetId: string;
  result: Prisma.JsonValue;
  files: { id: string; slot: string; playbackKey: string | null; ninaAbsentAt: Date | null }[];
}

/**
 * ギャラリーの 1 ページ (ページと /api/gallery で同じもの)。`ids` は `getGalleryIds` の一覧 (並びも条件もそちらで決まる)。
 *
 * 長い動画で、場面の切り抜き (VideoSceneFile の mp4) が非公開 R2 に写してあるものは、元動画の 1 枚の代わりに
 * 切り抜きを場面の順に並べる (ギャラリーは顔を見るためのもので、長い動画の大半は本人が映っていない)。
 * 元動画へはビューアの「元動画を開く」で飛ぶ。写す前の動画は元動画のまま出る。
 *
 * ページ送りはアセットの単位 (cursor はアセットの id)。切り抜きに開いた分だけ 1 ページの項目は 40 を超える。
 * 以前は RLS 越しに一覧の条件 (顔認識の EXISTS など) を毎回評価していて、本番の p90 が 4〜20 秒だった (2026-12-18)。
 * 今は id の一覧 (キャッシュ) から 40 件を切り出し、その 40 件だけを閲覧者の RLS を通して読む
 */
export async function readGalleryPage(
  clearance: string,
  ids: string[],
  cursor: string | null,
  options: { clipsOnly?: boolean } = {}
): Promise<{ items: GalleryItem[]; nextCursor: string | null }> {
  const size = options.clipsOnly ? CLIPS_PAGE_SIZE : GALLERY_PAGE_SIZE;
  const { pageIds, nextCursor } = galleryPageSlice(ids, cursor, size);
  const items = await readGalleryItemsByIds(clearance, pageIds, { clipsOnly: options.clipsOnly });
  return { items, nextCursor };
}

/** id の一覧の上限 (2026-12 時点で顔認識の絞り込みは約 4,600 件) */
export const SLIDESHOW_MAX_IDS = 20_000;

/**
 * 「大きく写っているもの」とみなす、坂井新奈の顔の枠の高さ (画像の高さに対する割合) の下限。
 * 本番の画像 3,872 枚の分布 (2026-12-18) は 0.06〜0.10 に山があり (ステージの引きの集合写真)、0.10 から上は平ら
 * (立ち姿の 1 人・寄りの写真)。谷の 0.10 で切る。動画は顔を見つけたコマの中で最大のもの
 */
export const LARGE_FACE_MIN_HEIGHT = 0.1;

/**
 * ギャラリーの一覧・スライドショーで回すアセットの id を、並べる順にすべて返す。直接呼ばず `getGalleryIds` (キャッシュ) を使う。
 *
 * RLS 越しだと行ごとにポリシーが走って重い (docs/performance.md) ので、
 * RLS をバイパスし、閲覧者のクリアランスを `classificationFilterSql` で明示して絞る
 * (FaceDetection / AssetEntity の RLS は親の Asset の classification だけで決まるので同じ結果になる)。
 * Prisma の `some` (`id IN (SELECT …)`) では、顔認識の絞り込み (約 4,500 件) の初回の計測で 5.8 秒かかった
 * (2 回目以降は 0.1〜0.4 秒)。EXISTS の手書きは 0.1〜0.6 秒で、Prisma と同じ id・同じ並びになることを
 * 4 つの絞り込み × 2 つのクリアランスで突き合わせた (2026-12-18)。
 * 返すのは id だけで、中身は `readGalleryItemsByIds` が閲覧者の RLS を通して読む。
 * 人が「坂井新奈は出ていない」にしたもの (`ninaAbsent`) は外す
 */
export async function readGalleryIds(clearance: string, filter: GalleryFilter): Promise<string[]> {
  const {
    entityIds,
    kind,
    faceEntityId,
    sceneClipAssetIds = [],
    includeAudio = false,
    clipsOnly = false,
    largeFace = false,
  } = filter;
  const byEntities = entityIds.map(
    (id) => Prisma.sql`EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a.id AND ae."entityId" = ${id})`
  );
  const visual: Prisma.Sql[] = [
    kind ? Prisma.sql`a.kind = ${kind}::"AssetKind"` : Prisma.sql`a.kind IN ('image', 'video')`,
    Prisma.sql`a."thumbnailUrl" IS NOT NULL`,
    ...byEntities,
  ];
  if (clipsOnly) {
    // 切り抜きを写した動画だけ (切り抜き自体が場面ワーカーの顔の追跡で切り出したもの。顔の絞り込みは掛けない)
    visual.push(
      sceneClipAssetIds.length > 0
        ? Prisma.sql`a.kind = 'video' AND a.id IN (${Prisma.join(sceneClipAssetIds)})`
        : Prisma.sql`FALSE`
    );
  } else if (faceEntityId) {
    // 切り抜きには顔の枠が無い (場面の分析の結果は時刻とファイルだけ) ので、大きさの絞り込みは顔認識の結果にだけ掛ける
    const large = largeFace ? Prisma.sql` AND (fd.y2 - fd.y1) >= ${LARGE_FACE_MIN_HEIGHT}` : Prisma.empty;
    const byFace = Prisma.sql`EXISTS (SELECT 1 FROM "FaceDetection" fd WHERE fd."assetId" = a.id AND (
      (fd.status = 'auto' AND fd."predictedEntityId" = ${faceEntityId})
      OR (fd.status = 'confirmed' AND fd."confirmedEntityId" = ${faceEntityId}))${large})`;
    visual.push(
      sceneClipAssetIds.length > 0
        ? Prisma.sql`(${byFace} OR a.id IN (${Prisma.join(sceneClipAssetIds)}))`
        : byFace
    );
  }
  let cond = Prisma.sql`(${Prisma.join(visual, " AND ")})`;
  if (includeAudio) {
    const audio = [Prisma.sql`a.kind = 'audio'`, Prisma.sql`a."playbackKey" IS NOT NULL`, ...byEntities];
    cond = Prisma.sql`(${cond} OR (${Prisma.join(audio, " AND ")}))`;
  }
  const rows = await prismaInternal.$queryRaw<{ id: string }[]>`
    SELECT a.id FROM "Asset" a
    WHERE ${cond} AND NOT a."ninaAbsent" AND ${classificationFilterSql(clearance)}
    ORDER BY a."canonicalDate" DESC NULLS LAST, a."createdAt" DESC
    LIMIT ${SLIDESHOW_MAX_IDS}`;
  return rows.map((r) => r.id);
}

/**
 * 渡した id の項目を、渡した順に返す (読めないもの・ギャラリーに出せない種類は抜ける)。切り抜きはその場で開く。
 * `largeImages` は PC のスライドショー用の大きい画像の署名付き URL を付ける (一覧には付けない)。
 * `clipsOnly` は切り抜きに開けなかった動画 (場面の結果が読めないもの) を落とす
 */
export async function readGalleryItemsByIds(
  clearance: string,
  ids: string[],
  options: { largeImages?: boolean; clipsOnly?: boolean } = {}
): Promise<GalleryItem[]> {
  if (ids.length === 0) return [];
  const { rows, tasks, replaced } = await withClearance(clearance, async (tx) => {
    const rows = await tx.asset.findMany({
      // 人が「坂井新奈は出ていない」にしたもの (ギャラリーの「写っていない」) は、id の一覧のキャッシュに残っていても出さない
      where: { id: { in: ids }, kind: { in: ["image", "video", "audio"] }, ninaAbsent: false },
      select: GALLERY_SELECT,
    });
    const images = rows.filter((r) => r.kind === "image").map((r) => r.id);
    return { rows, tasks: await readSceneTasks(tx, rows), replaced: await replacedPhotos(tx, images) };
  });
  const order = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const all = (await rowsToItems(rows, tasks)).map((it) => (replaced.has(it.assetId) ? { ...it, replaced: true } : it));
  const items = options.clipsOnly ? all.filter((it) => it.clip) : all;
  if (!options.largeImages) return items;
  // 読めた行の画像にだけ署名する
  return Promise.all(
    items.map(async (it) => (it.kind === "image" ? { ...it, largeUrl: await signPlaybackUrl(largeImageKey(it.assetId)) } : it))
  );
}

/** 切り抜きを 1 本でも写した動画の分析 (写していない動画の result の JSON は読まない) */
async function readSceneTasks(tx: TransactionClient, rows: GalleryRow[]): Promise<SceneTaskRow[]> {
  const videoIds = rows.filter((r) => r.kind === "video").map((r) => r.id);
  if (videoIds.length === 0 || !isVideoPlaybackConfigured()) return [];
  return tx.videoSceneTask.findMany({
    where: {
      assetId: { in: videoIds },
      kind: "analyze",
      status: "ready",
      files: { some: { mimeType: "video/mp4", playbackKey: { not: null } } },
    },
    orderBy: { createdAt: "desc" },
    select: { assetId: true, result: true, files: { select: { id: true, slot: true, playbackKey: true, ninaAbsentAt: true } } },
  });
}

async function rowsToItems(rows: GalleryRow[], tasks: SceneTaskRow[]): Promise<GalleryItem[]> {
  const taskByAsset = new Map<string, SceneTaskRow>();
  for (const t of tasks) if (!taskByAsset.has(t.assetId)) taskByAsset.set(t.assetId, t);
  return (await Promise.all(rows.map((row) => toItems(row, taskByAsset.get(row.id))))).flat();
}

/**
 * 画面に渡す形にする。再生用コピー・切り抜きは署名付き URL にして渡し、key そのものは渡さない。
 * row / task は閲覧者のクリアランス (`withClearance`) で読んだものだけを渡すこと
 */
async function toItems(row: GalleryRow, task: SceneTaskRow | undefined): Promise<GalleryItem[]> {
  const { playbackKey, canonicalDate, createdAt, ...rest } = row;
  const dates = { canonicalDate: canonicalDate?.toISOString() ?? null, createdAt: createdAt.toISOString() };

  const copied = task ? sceneClips(task.result, task.files).filter((c) => c.clip.playbackKey) : [];
  // 人が「坂井新奈は写っていない」にした切り抜きは出さない。全部そうなら元動画も出さない (元動画に戻すと写っていないものが出る)
  const absent = new Set(task?.files.filter((f) => f.ninaAbsentAt).map((f) => f.id));
  const clips = copied.filter((c) => !absent.has(c.clip.id));
  if (copied.length > 0 && clips.length === 0) return [];
  if (clips.length > 0) {
    return Promise.all(
      clips.map(async (c) => ({
        id: `clip:${c.clip.id}`,
        assetId: row.id,
        title: `${row.title}（${formatSceneTime(c.startSec)}〜）`,
        kind: "video",
        // 表紙の縮小をまだ写していなければ、元動画のサムネイル (公開 R2) で代える
        thumbnailUrl: (await signPlaybackUrl(c.poster?.playbackKey)) ?? row.thumbnailUrl,
        storageKey: null,
        storageProvider: null,
        playbackUrl: await signPlaybackUrl(c.clip.playbackKey),
        clip: { startSec: c.startSec, endSec: c.endSec },
        ...dates,
      }))
    );
  }

  return [
    {
      ...rest,
      assetId: row.id,
      // 音声の再生用コピーも同じバケットに置く (スライドショーの「音声も流す」)
      playbackUrl: rest.kind === "video" || rest.kind === "audio" ? await signPlaybackUrl(playbackKey) : null,
      clip: null,
      ...dates,
    },
  ];
}
