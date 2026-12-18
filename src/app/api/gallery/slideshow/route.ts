import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { parseGalleryParams } from "@/lib/gallery/filters";
import { readGalleryIds, readGalleryItemsByIds } from "@/lib/gallery/items";
import { getSceneClipAssetIds } from "@/lib/gallery/scene-clip-assets";

/** 1 回に中身を返す数 (スライドショーは数件先までしか読まない) */
const MAX_IDS_PER_REQUEST = 30;

/**
 * 絞り込みごとの id の一覧。スライドショーは 1 周ごとに読み直すので、開き直しや周の変わり目で DB を何度も読まないよう
 * 5 分覚えておく。キーは閲覧者のクリアランスと絞り込み (どちらも引数なので unstable_cache のキーに入る)
 */
const cachedIds = unstable_cache(
  async (clearance: string, query: string): Promise<string[]> => {
    const filter = parseGalleryParams(new URLSearchParams(query));
    return readGalleryIds(clearance, {
      ...filter,
      sceneClipAssetIds: filter.faceEntityId ? await getSceneClipAssetIds() : [],
    });
  },
  ["gallery-slideshow-ids"],
  { revalidate: 300 }
);

/**
 * ギャラリーのスライドショー。
 * - `GET ?<一覧と同じ絞り込み>[&audio=1]` → `{ ids }` (一覧と同じ並びの、アセットの id すべて)
 * - `GET ?ids=a,b,c` → `{ items }` (渡した順。切り抜きのある動画は切り抜きに開く。署名付き URL はここで付ける)
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;

  const idsParam = params.get("ids");
  if (idsParam !== null) {
    const ids = [...new Set(idsParam.split(",").filter(Boolean))].slice(0, MAX_IDS_PER_REQUEST);
    const items = await readGalleryItemsByIds(session.user.clearance, ids);
    return NextResponse.json({ items });
  }

  // キャッシュのキーが揺れないように、使う引数だけを決まった順に並べる
  const filter = parseGalleryParams(params);
  const key = new URLSearchParams();
  if (filter.entityIds.length > 0) key.set("entityIds", [...filter.entityIds].sort().join(","));
  if (filter.kind) key.set("kind", filter.kind);
  if (filter.faceEntityId) key.set("face", filter.faceEntityId);
  if (filter.includeAudio) key.set("audio", "1");
  const ids = await cachedIds(session.user.clearance, key.toString());
  return NextResponse.json({ ids });
}
