import { withSession } from "@/lib/db";
import { accessibleClassifications } from "@/lib/classification";
import { getEntityById } from "@/lib/domain/entities";
import { dossierWhere, noteAsset } from "@/lib/ops/read";
import { emptySeen, type OpUser, type Seen } from "@/lib/ops/define";
import type { Viewing } from "./types";

/**
 * 「見ているもの」を、頼んだ人 (AI に渡してよい上限まで) の権限で読み直す。
 * 画面から来るのは種類と ID だけで、題名などは信じない。
 */
export interface Screen {
  /** ペーンに出す文 */
  label: string;
  /** AI に渡す中身 */
  data: object;
  seen: Seen;
}

const HIDDEN = "この画面の中身は渡せません";

export async function readScreen(user: OpUser, viewing: Viewing | null): Promise<Screen> {
  const seen = emptySeen();
  const hidden: Screen = { label: HIDDEN, data: { note: "見ている画面の中身は、機密が上か見つからないため渡されていない。「これ」と言われたら、渡されていないと答える" }, seen };
  if (!viewing) return { label: "", data: { note: "見ているものは外されている" }, seen };

  switch (viewing.kind) {
    case "page":
      return { label: "", data: { page: viewing.path }, seen };
    case "asset":
    case "assets": {
      const ids = viewing.kind === "asset" ? [viewing.id] : [...new Set(viewing.ids)];
      const rows = await withSession(user, (tx) =>
        tx.asset.findMany({
          where: { id: { in: ids }, classification: { in: accessibleClassifications(user.clearance) } },
          select: { id: true, title: true, kind: true, canonicalDate: true },
        }),
      );
      if (rows.length === 0) return hidden;
      const byId = new Map(rows.map((r) => [r.id, r]));
      const list = ids.flatMap((id) => byId.get(id) ?? []);
      for (const a of list) noteAsset(seen, a);
      const items = list.map((a) => ({ id: a.id, title: a.title, ...{ meta: seen.assets.get(a.id)!.meta } }));
      if (viewing.kind === "asset") return { label: list[0].title || "題名のない素材", data: { viewingAsset: items[0] }, seen };
      return {
        label: `選んだ素材 ${list.length} 件`,
        data: { selectedAssets: items, ...(list.length < ids.length ? { note: `${ids.length - list.length} 件は渡せない` } : {}) },
        seen,
      };
    }
    case "dossier": {
      const d = await withSession(user, (tx) =>
        tx.dossier.findFirst({ where: { ...dossierWhere(user), id: viewing.id }, select: { id: true, title: true, _count: { select: { items: true } } } }),
      );
      if (!d) return hidden;
      seen.dossiers.set(d.id, { title: d.title });
      return { label: `企画「${d.title}」`, data: { viewingDossier: { id: d.id, title: d.title, itemCount: d._count.items } }, seen };
    }
    case "article": {
      const a = await withSession(user, (tx) =>
        tx.article.findUnique({ where: { shortId: viewing.id }, select: { shortId: true, title: true, dossierId: true } }),
      );
      if (!a) return hidden;
      seen.articles.set(a.shortId, { title: a.title });
      const d = a.dossierId
        ? await withSession(user, (tx) => tx.dossier.findFirst({ where: { ...dossierWhere(user), id: a.dossierId! }, select: { id: true, title: true } }))
        : null;
      if (d) seen.dossiers.set(d.id, { title: d.title });
      return { label: `記事「${a.title}」`, data: { viewingArticle: { shortId: a.shortId, title: a.title, dossier: d } }, seen };
    }
    case "entity": {
      const e = await getEntityById(viewing.id, user.clearance);
      if (!e) return hidden;
      return { label: e.canonicalName, data: { viewingEntity: { type: e.type, name: e.canonicalName } }, seen };
    }
  }
}
