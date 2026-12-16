import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { listEditableDossiers } from "@/lib/domain/dossiers";
import { getCachedEntityList } from "@/lib/cache";
import { GalleryGrid } from "./gallery-grid";
import { readGalleryPage } from "@/lib/gallery/items";
import { galleryWhere } from "@/lib/gallery/filters";
import { getSceneClipAssetIds } from "@/lib/gallery/scene-clip-assets";
import type { ClearanceLevel } from "@prisma/client";

const NINA_ENTITY_ID = "cmmtp8vrg0004mo381neyztvn";

export default async function GalleryPage() {
  const session = await auth();
  // middleware がログインへ飛ばすが、レンダリングはそれと競合して走る。
  // ガードしないと未認証リクエストのたびにサーバー側で例外になる
  if (!session?.user) notFound();

  const [{ items, nextCursor }, entities, editableDossiers] = await Promise.all([
    // 顔認識の絞り込みは既定でオン (ギャラリーは顔を見るためのもの。人物タグだけだと写っていない動画も出る)
    getSceneClipAssetIds().then((sceneClipAssetIds) =>
      readGalleryPage(
        session.user.clearance,
        galleryWhere({ entityIds: [NINA_ENTITY_ID], faceEntityId: NINA_ENTITY_ID, sceneClipAssetIds }),
        null
      )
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
