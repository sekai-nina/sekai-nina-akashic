import type { Prisma } from "@prisma/client";
import { withClearance } from "@/lib/db";
import { isVideoPlaybackConfigured, signPlaybackUrl } from "@/lib/r2/videos";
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
      orderBy: [{ canonicalDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      take: GALLERY_PAGE_SIZE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: GALLERY_SELECT,
    });
    const videoIds = rows.slice(0, GALLERY_PAGE_SIZE).filter((r) => r.kind === "video").map((r) => r.id);
    // 切り抜きを 1 本も写していない動画の分析は読まない (result の JSON を読まずに済む)
    const tasks: SceneTaskRow[] =
      videoIds.length > 0 && isVideoPlaybackConfigured()
        ? await tx.videoSceneTask.findMany({
            where: {
              assetId: { in: videoIds },
              kind: "analyze",
              status: "ready",
              files: { some: { mimeType: "video/mp4", playbackKey: { not: null } } },
            },
            orderBy: { createdAt: "desc" },
            select: { assetId: true, result: true, files: { select: { id: true, slot: true, playbackKey: true } } },
          })
        : [];
    return { rows, tasks };
  });

  const hasMore = rows.length > GALLERY_PAGE_SIZE;
  const page = rows.slice(0, GALLERY_PAGE_SIZE);
  const taskByAsset = new Map<string, SceneTaskRow>();
  for (const t of tasks) if (!taskByAsset.has(t.assetId)) taskByAsset.set(t.assetId, t);

  const items = (
    await Promise.all(page.map((row) => toItems(row, taskByAsset.get(row.id))))
  ).flat();
  return { items, nextCursor: hasMore ? page[page.length - 1].id : null };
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
      playbackUrl: rest.kind === "video" ? await signPlaybackUrl(playbackKey) : null,
      clip: null,
      ...dates,
    },
  ];
}
