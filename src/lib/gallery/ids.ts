import { unstable_cache } from "next/cache";
import { galleryFilterKey, parseGalleryParams, type GalleryFilter } from "@/lib/gallery/filters";
import { readGalleryIds } from "@/lib/gallery/items";
import { getSceneClipAssetIds } from "@/lib/gallery/scene-clip-assets";

/**
 * 絞り込みごとの id の一覧 (ギャラリーの一覧とスライドショーで共有)。4 分で古くなり、5 分ごとの cron
 * (`/api/cron/gallery-ids`) がよく開く絞り込みを読み直しておく。
 *
 * 一覧の条件 (人物タグ・顔認識の EXISTS) は、DB のキャッシュが冷えていると FaceDetection (顔の埋め込みで行が大きい)・
 * AssetEntity・Asset を読みに行って 5〜10 秒かかる (2026-12-18 の計測)。ページを開くたびに払わないよう、ここで覚える。
 * 期限が切れても古い一覧をすぐ返し、裏で読み直す (unstable_cache の振る舞い)。新しいアセットが一覧に出るのは最大 5 分ほど後。
 * キーは閲覧者のクリアランスと絞り込み。中身 (タイトル・URL) は覚えず、毎回閲覧者の RLS を通して読むので、
 * 消したり機密に上げたりしたアセットは一覧の id に残っていても出ない
 */
const cachedIds = unstable_cache(
  async (clearance: string, key: string): Promise<string[]> => {
    const filter = parseGalleryParams(new URLSearchParams(key));
    const needsClips = filter.clipsOnly || !!filter.faceEntityId;
    return readGalleryIds(clearance, {
      ...filter,
      sceneClipAssetIds: needsClips ? await getSceneClipAssetIds() : [],
    });
  },
  ["gallery-ids"],
  // cron (5 分ごと) より短くして、cron が読むたびに裏で作り直させる
  { revalidate: 240 }
);

export function getGalleryIds(clearance: string, filter: GalleryFilter): Promise<string[]> {
  return cachedIds(clearance, galleryFilterKey(filter));
}
