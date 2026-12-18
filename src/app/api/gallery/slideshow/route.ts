import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { parseGalleryParams } from "@/lib/gallery/filters";
import { readGalleryItemsByIds } from "@/lib/gallery/items";
import { getGalleryIds } from "@/lib/gallery/ids";

/** 1 回に中身を返す数 (スライドショーは数件先までしか読まない) */
const MAX_IDS_PER_REQUEST = 30;

/**
 * ギャラリーのスライドショー。
 * - `GET ?<一覧と同じ絞り込み>[&large=1][&audio=1]` → `{ ids }` (一覧と同じ並びの、アセットの id すべて。`getGalleryIds` で 5 分覚える)
 * - `GET ?ids=a,b,c[&clips=1]` → `{ items }` (渡した順。切り抜きのある動画は切り抜きに開く。署名付き URL はここで付ける)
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
    const items = await readGalleryItemsByIds(session.user.clearance, ids, {
      largeImages: true,
      clipsOnly: params.get("clips") === "1",
    });
    return NextResponse.json({ items });
  }

  const ids = await getGalleryIds(session.user.clearance, parseGalleryParams(params));
  return NextResponse.json({ ids });
}
