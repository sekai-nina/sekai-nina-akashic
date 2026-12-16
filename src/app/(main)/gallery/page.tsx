import { notFound } from "next/navigation";
import { withClearance } from "@/lib/db";
import { auth } from "@/lib/auth";
import { listEditableDossiers } from "@/lib/domain/dossiers";
import { getCachedEntityList } from "@/lib/cache";
import { GalleryGrid } from "./gallery-grid";
import { GALLERY_SELECT, toGalleryItems } from "@/lib/gallery/items";
import { galleryWhere } from "@/lib/gallery/filters";
import type { ClearanceLevel } from "@prisma/client";

const PAGE_SIZE = 40;
const NINA_ENTITY_ID = "cmmtp8vrg0004mo381neyztvn";

export default async function GalleryPage() {
  const session = await auth();
  // middleware がログインへ飛ばすが、レンダリングはそれと競合して走る。
  // ガードしないと未認証リクエストのたびにサーバー側で例外になる
  if (!session?.user) notFound();

  const [assets, entities, editableDossiers] = await Promise.all([
    withClearance(session.user.clearance, (tx) =>
      tx.asset.findMany({
        // 顔認識の絞り込みは既定でオン (ギャラリーは顔を見るためのもの。人物タグだけだと写っていない動画も出る)
        where: galleryWhere({ entityIds: [NINA_ENTITY_ID], faceEntityId: NINA_ENTITY_ID }),
        orderBy: [
          { canonicalDate: { sort: "desc", nulls: "last" } },
          { createdAt: "desc" },
        ],
        take: PAGE_SIZE + 1,
        select: GALLERY_SELECT,
      })
    ),
    getCachedEntityList(session.user.clearance as ClearanceLevel),
    listEditableDossiers(session.user).then((ds) => ds.map((d) => ({ id: d.id, title: d.title }))),
  ]);

  const blogEntity = entities.find(
    (e) => e.type === "tag" && e.canonicalName === "ブログ"
  );
  const talkEntity = entities.find(
    (e) => e.type === "tag" && e.canonicalName === "トーク"
  );

  const hasMore = assets.length > PAGE_SIZE;
  const items = await toGalleryItems(assets.slice(0, PAGE_SIZE));
  const nextCursor = hasMore ? items[items.length - 1].id : null;

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900">ギャラリー</h1>
      </div>
      <GalleryGrid
        initialItems={items}
        initialCursor={nextCursor}
        entityId={NINA_ENTITY_ID}
        editableDossiers={editableDossiers}
        filterOptions={{
          blogEntityId: blogEntity?.id ?? null,
          talkEntityId: talkEntity?.id ?? null,
        }}
      />
    </div>
  );
}
