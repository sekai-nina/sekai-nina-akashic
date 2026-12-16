import { unstable_cache } from "next/cache";
import { prismaInternal } from "@/lib/db";

/**
 * 場面の切り抜きを 1 本でも R2 に写した動画の id (2026-12 時点で約 100 本)。
 *
 * ギャラリーの「顔認識」の絞り込みは、これらの動画も通す。長い動画は顔認識ワーカー (omokage) の対象外で
 * FaceDetection がほぼ無いが、切り抜きは場面ワーカーが坂井新奈の顔を時間的に追って切り出したものなので、
 * 顔認識で判定したものとして扱う (docs/video-scenes-design.md「ギャラリーで切り抜きを見せる」)。
 *
 * RLS 越しの一覧の中で VideoSceneTask / VideoSceneFile を EXISTS で引くと 13〜52 秒かかった (場面の行ごとに
 * 親の動画の RLS が走る) ので、id だけを RLS をバイパスして読み、一覧では `id IN (...)` にする。
 * 返すのは id だけで、一覧の問い合わせは閲覧者の RLS を通るので、見えない動画は出ない。
 * 新しく写した切り抜きは最大 1 時間後に絞り込みへ入る (写すのは 1 日 1 回)
 */
export const getSceneClipAssetIds = unstable_cache(
  async (): Promise<string[]> => {
    const rows = await prismaInternal.videoSceneTask.findMany({
      where: {
        kind: "analyze",
        status: "ready",
        files: { some: { mimeType: "video/mp4", playbackKey: { not: null } } },
      },
      select: { assetId: true },
      distinct: ["assetId"],
    });
    return rows.map((r) => r.assetId);
  },
  ["gallery-scene-clip-assets"],
  { revalidate: 3600 }
);
