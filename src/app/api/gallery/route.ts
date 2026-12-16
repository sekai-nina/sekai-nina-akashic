import { auth } from "@/lib/auth";
import { withClearance } from "@/lib/db";
import { NextResponse } from "next/server";
import { GALLERY_SELECT, toGalleryItems } from "@/lib/gallery/items";
import { galleryWhere, parseGalleryParams } from "@/lib/gallery/filters";

const PAGE_SIZE = 40;

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor");
  const where = galleryWhere(parseGalleryParams(url.searchParams));

  const assets = await withClearance(session.user.clearance, (tx) =>
    tx.asset.findMany({
      where,
      orderBy: [
        { canonicalDate: { sort: "desc", nulls: "last" } },
        { createdAt: "desc" },
      ],
      take: PAGE_SIZE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: GALLERY_SELECT,
    })
  );

  const hasMore = assets.length > PAGE_SIZE;
  const items = await toGalleryItems(assets.slice(0, PAGE_SIZE));
  const nextCursor = hasMore ? items[items.length - 1].id : null;

  return NextResponse.json({ items, nextCursor });
}
