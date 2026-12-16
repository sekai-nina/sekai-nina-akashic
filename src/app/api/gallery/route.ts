import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { readGalleryPage } from "@/lib/gallery/items";
import { galleryWhere, parseGalleryParams } from "@/lib/gallery/filters";
import { getSceneClipAssetIds } from "@/lib/gallery/scene-clip-assets";

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor");
  const filter = parseGalleryParams(url.searchParams);
  const where = galleryWhere({
    ...filter,
    sceneClipAssetIds: filter.faceEntityId ? await getSceneClipAssetIds() : [],
  });
  const { items, nextCursor } = await readGalleryPage(session.user.clearance, where, cursor);
  return NextResponse.json({ items, nextCursor });
}
