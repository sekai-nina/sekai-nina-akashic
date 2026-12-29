import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { listEditableDossiers } from "@/lib/domain/dossiers";
import { getCachedEntityList } from "@/lib/cache";
import { GalleryGrid } from "./gallery-grid";
import { readGalleryPage } from "@/lib/gallery/items";
import { getGalleryIds } from "@/lib/gallery/ids";
import type { ClearanceLevel } from "@prisma/client";

const NINA_ENTITY_ID = "cmmtp8vrg0004mo381neyztvn";

export default async function GalleryPage() {
  const session = await auth();
  // middleware がログインへ飛ばすが、レンダリングはそれと競合して走る。
  // ガードしないと未認証リクエストのたびにサーバー側で例外になる
  if (!session?.user) notFound();

  // どこで待ったかを、遅いときだけ残す (本番で読み込みが遅いと言われたときの切り分け用)
  const started = Date.now();
  const lap: Record<string, number> = {};
  const timed = <T,>(name: string, p: Promise<T>) => p.finally(() => (lap[name] = Date.now() - started));
  const [{ items, nextCursor }, entities, editableDossiers] = await Promise.all([
    // 顔認識の絞り込みは既定でオン (ギャラリーは顔を見るためのもの。人物タグだけだと写っていない動画も出る)
    timed("ids", getGalleryIds(session.user.clearance, { entityIds: [NINA_ENTITY_ID], faceEntityId: NINA_ENTITY_ID })).then(
      (ids) => timed("page", readGalleryPage(session.user.clearance, ids, null))
    ),
    timed("entities", getCachedEntityList(session.user.clearance as ClearanceLevel)),
    timed("dossiers", listEditableDossiers(session.user).then((ds) => ds.map((d) => ({ id: d.id, title: d.title })))),
  ]);
  const total = Date.now() - started;
  if (total >= 1_500) console.warn(`[gallery-timing] ${total}ms ${Object.entries(lap).map(([k, v]) => `${k}=${v}`).join(" ")}`);

  const blogEntity = entities.find(
    (e) => e.type === "tag" && e.canonicalName === "ブログ"
  );
  const talkEntity = entities.find(
    (e) => e.type === "tag" && e.canonicalName === "トーク"
  );

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-6 max-md:mb-0">
        <h1 className="max-md:sr-only text-2xl font-bold text-slate-900">ギャラリー</h1>
      </div>
      <GalleryGrid
        initialItems={items}
        initialCursor={nextCursor}
        entityId={NINA_ENTITY_ID}
        editableDossiers={editableDossiers}
        canEdit={session.user.role === "admin" || session.user.role === "member"}
        filterOptions={{
          blogEntityId: blogEntity?.id ?? null,
          talkEntityId: talkEntity?.id ?? null,
        }}
      />
    </div>
  );
}
