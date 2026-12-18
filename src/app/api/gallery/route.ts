import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { readGalleryPage } from "@/lib/gallery/items";
import { parseGalleryParams } from "@/lib/gallery/filters";
import { getGalleryIds } from "@/lib/gallery/ids";

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor");
  // 一覧では大きさの絞り込みと音声は使わない (スライドショーだけのもの)
  const filter = { ...parseGalleryParams(url.searchParams), largeFace: false, includeAudio: false };
  const started = Date.now();
  const ids = await getGalleryIds(session.user.clearance, filter);
  const idsMs = Date.now() - started;
  const { items, nextCursor } = await readGalleryPage(session.user.clearance, ids, cursor, {
    clipsOnly: filter.clipsOnly,
  });
  const total = Date.now() - started;
  if (total >= 1_500) console.warn(`[gallery-timing] api ${total}ms ids=${idsMs} page=${total - idsMs}`);
  return NextResponse.json({ items, nextCursor });
}
