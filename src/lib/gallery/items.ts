import { Prisma } from "@prisma/client";
import { prismaInternal, withClearance, type TransactionClient } from "@/lib/db";
import { classificationFilterSql } from "@/lib/classification";
import type { GalleryFilter } from "@/lib/gallery/filters";
import { isVideoPlaybackConfigured, largeImageKey, signPlaybackUrl } from "@/lib/r2/videos";
import { formatSceneTime, sceneClips } from "@/lib/gallery/scene-clips";
import type { GalleryItem } from "@/app/(main)/gallery/gallery-types";

export const GALLERY_PAGE_SIZE = 40;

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
  files: { id: string; slot: string; playbackKey: string | null }[];
}

/**
 * ギャラリーの 1 ページ (ページと /api/gallery で同じもの)。
 *
 * 長い動画で、場面の切り抜き (VideoSceneFile の mp4) が非公開 R2 に写してあるものは、元動画の 1 枚の代わりに
 * 切り抜きを場面の順に並べる (ギャラリーは顔を見るためのもので、長い動画の大半は本人が映っていない)。
 * 元動画へはビューアの「元動画を開く」で飛ぶ。写す前の動画は元動画のまま出る。
 *
 * ページ送りはアセットの単位 (cursor はアセットの id)。切り抜きに開いた分だけ 1 ページの項目は 40 を超える。
 * アセットと場面は同じ withClearance のトランザクションで読む (場面は親の動画の classification で RLS が効く)
 */
export async function readGalleryPage(
  clearance: string,
  where: Prisma.AssetWhereInput,
  cursor: string | null
): Promise<{ items: GalleryItem[]; nextCursor: string | null }> {
  const { rows, tasks } = await withClearance(clearance, async (tx) => {
    const rows = await tx.asset.findMany({
      where,
      orderBy: GALLERY_ORDER,
      take: GALLERY_PAGE_SIZE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: GALLERY_SELECT,
    });
    return { rows, tasks: await readSceneTasks(tx, rows.slice(0, GALLERY_PAGE_SIZE)) };
  });

  const hasMore = rows.length > GALLERY_PAGE_SIZE;
  const page = rows.slice(0, GALLERY_PAGE_SIZE);
  return { items: await rowsToItems(page, tasks), nextCursor: hasMore ? page[page.length - 1].id : null };
}

const GALLERY_ORDER: Prisma.AssetOrderByWithRelationInput[] = [
  { canonicalDate: { sort: "desc", nulls: "last" } },
  { createdAt: "desc" },
];

/** スライドショーが 1 周で回す数の上限 (2026-12 時点で顔認識の絞り込みは約 4,500 件) */
export const SLIDESHOW_MAX_IDS = 20_000;

/**
 * スライドショーで回すアセットの id を、一覧と同じ並び・同じ条件 (`galleryWhere`) ですべて返す。
 *
 * 一覧は 41 件で打ち切れるが、こちらは全件を読む。RLS 越しだと行ごとにポリシーが走って重い (docs/performance.md) ので、
 * RLS をバイパスし、閲覧者のクリアランスを `classificationFilterSql` で明示して絞る
 * (FaceDetection / AssetEntity の RLS は親の Asset の classification だけで決まるので同じ結果になる)。
 * Prisma の `some` (`id IN (SELECT …)`) では、顔認識の絞り込み (約 4,500 件) の初回の計測で 5.8 秒かかった
 * (2 回目以降は 0.1〜0.4 秒)。EXISTS の手書きは 0.1〜0.6 秒で、Prisma と同じ id・同じ並びになることを
 * 4 つの絞り込み × 2 つのクリアランスで突き合わせた (2026-12-18)。
 * 返すのは id だけで、中身は `readGalleryItemsByIds` が閲覧者の RLS を通して読む
 */
export async function readGalleryIds(clearance: string, filter: GalleryFilter): Promise<string[]> {
  const { entityIds, kind, faceEntityId, sceneClipAssetIds = [], includeAudio = false } = filter;
  const byEntities = entityIds.map(
    (id) => Prisma.sql`EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a.id AND ae."entityId" = ${id})`
  );
  const visual: Prisma.Sql[] = [
    kind ? Prisma.sql`a.kind = ${kind}::"AssetKind"` : Prisma.sql`a.kind IN ('image', 'video')`,
    Prisma.sql`a."thumbnailUrl" IS NOT NULL`,
    ...byEntities,
  ];
  if (faceEntityId) {
    const byFace = Prisma.sql`EXISTS (SELECT 1 FROM "FaceDetection" fd WHERE fd."assetId" = a.id AND (
      (fd.status = 'auto' AND fd."predictedEntityId" = ${faceEntityId})
      OR (fd.status = 'confirmed' AND fd."confirmedEntityId" = ${faceEntityId})))`;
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
    WHERE ${cond} AND ${classificationFilterSql(clearance)}
    ORDER BY a."canonicalDate" DESC NULLS LAST, a."createdAt" DESC
    LIMIT ${SLIDESHOW_MAX_IDS}`;
  return rows.map((r) => r.id);
}

/** 渡した id の項目を、渡した順に返す (読めないもの・ギャラリーに出せない種類は抜ける)。切り抜きはその場で開く */
export async function readGalleryItemsByIds(clearance: string, ids: string[]): Promise<GalleryItem[]> {
  if (ids.length === 0) return [];
  const { rows, tasks } = await withClearance(clearance, async (tx) => {
    const rows = await tx.asset.findMany({
      where: { id: { in: ids }, kind: { in: ["image", "video", "audio"] } },
      select: GALLERY_SELECT,
    });
    return { rows, tasks: await readSceneTasks(tx, rows) };
  });
  const order = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const items = await rowsToItems(rows, tasks);
  // PC のスライドショー用の大きい画像 (一覧の API には付けない。読めた行の画像にだけ署名する)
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
    select: { assetId: true, result: true, files: { select: { id: true, slot: true, playbackKey: true } } },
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

  const clips = task ? sceneClips(task.result, task.files).filter((c) => c.clip.playbackKey) : [];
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
