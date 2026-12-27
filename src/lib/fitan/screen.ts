import { withSession } from "@/lib/db";
import { accessibleClassifications } from "@/lib/classification";
import { getEntityById } from "@/lib/domain/entities";
import { announcementForAi } from "@/lib/ops/announcements";
import { anniversaryForAi } from "@/lib/ops/anniversaries";
import { eventForScreen } from "@/lib/ops/events";
import { collectionForAi } from "@/lib/ops/reports";
import { songForAi } from "@/lib/ops/songs";
import { readClips } from "@/lib/ops/clips";
import { placeForAi } from "@/lib/ops/places";
import { dossierWhere, noteAsset } from "@/lib/ops/read";
import { emptySeen, type OpUser, type Seen } from "@/lib/ops/define";
import type { ArticleTemplate } from "@prisma/client";
import { getTemplate } from "@/lib/article-workflow/templates";
import { MAX_SELECTED } from "./limits";
import { EVENT, noteEvent, readStudio, type StudioSession } from "./studio";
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
  /** 作業台の本文があるとき */
  studio?: StudioSession;
  /** 保存前の本文がある記事 (shortId) */
  unsavedArticle?: string;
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
    case "clips": {
      const { items } = await readClips(user, seen, { ids: viewing.ids });
      if (!items.length) return hidden;
      const total = Math.max(viewing.total ?? 0, viewing.ids.length);
      const missing = total - items.length;
      return {
        label: missing ? `選んだクリップ ${total} 件のうち ${items.length} 件` : `選んだクリップ ${items.length} 件`,
        data: { ...(missing ? { note: `選んだ ${total} 件のうち ${missing} 件は渡せない (1 回に ${MAX_SELECTED} 件まで)。残りがあることを返事で伝える` } : {}), selectedClips: items },
        seen,
      };
    }
    case "studio": {
      const s = await readStudio(user, viewing, seen);
      // 直せない企画なら、本文は渡さずに企画として見せる
      return s ? { label: s.label, data: s.data, seen, studio: s.session, unsavedArticle: s.unsavedArticle } : readScreen(user, { kind: "dossier", id: viewing.dossierId });
    }
    case "dossier": {
      const d = await withSession(user, (tx) =>
        tx.dossier.findFirst({ where: { ...dossierWhere(user), id: viewing.id }, select: { id: true, title: true, articleTemplate: true, meetGreet: { select: EVENT }, live: { select: { id: true, name: true } }, _count: { select: { items: true, articles: true } } } }),
      );
      if (!d) return hidden;
      seen.dossiers.set(d.id, { title: d.title });
      const event = noteEvent(seen, d);
      return { label: `企画「${d.title}」`, data: { viewingDossier: { id: d.id, title: d.title, itemCount: d._count.items, ...event }, writing: writingNote(d._count.articles > 0, d.articleTemplate ?? (d.meetGreet ? "meetgreet" : d.live ? "live" : null)) }, seen };
    }
    case "article": {
      const a = await withSession(user, (tx) =>
        tx.article.findUnique({ where: { shortId: viewing.id }, select: { shortId: true, title: true, dossierId: true, draft: true } }),
      );
      if (!a) return hidden;
      seen.articles.set(a.shortId, { title: a.title });
      const d = a.dossierId
        ? await withSession(user, (tx) => tx.dossier.findFirst({ where: { ...dossierWhere(user), id: a.dossierId! }, select: { id: true, title: true } }))
        : null;
      if (d) seen.dossiers.set(d.id, { title: d.title });
      return { label: `記事「${a.title}」`, data: { viewingArticle: { shortId: a.shortId, title: a.title, published: !a.draft, dossier: d } }, seen };
    }
    case "word": {
      const e = await withSession(user, (tx) => tx.dictionaryEntry.findUnique({ where: { id: viewing.id }, select: { id: true, headword: true, published: true } }));
      if (!e) return hidden;
      seen.words.set(e.id, { title: e.headword });
      return { label: `辞典の「${e.headword}」`, data: { viewingDictionaryWord: { id: e.id, word: e.headword, onSite: e.published } }, seen };
    }
    case "place": {
      const place = await placeForAi(user, seen, viewing.id);
      if (!place) return hidden;
      return { label: `聖地「${place.name}」`, data: { viewingPlace: place }, seen };
    }
    case "announcement": {
      const a = await announcementForAi(viewing.id, seen);
      return a ? { label: `お知らせ「${a.title}」`, data: { viewingAnnouncement: a }, seen } : hidden;
    }
    case "anniversary": {
      const a = await anniversaryForAi(user, viewing.id, seen);
      return a ? { label: `記念日「${a.title}」`, data: { viewingAnniversary: a }, seen } : hidden;
    }
    case "meetgreet":
    case "live": {
      const e = await eventForScreen(user, viewing.kind, viewing.id, seen);
      if (!e) return hidden;
      return { label: viewing.kind === "live" ? `ライブ「${e.title}」` : e.title, data: { [viewing.kind === "live" ? "viewingLive" : "viewingMeetGreet"]: e.data }, seen };
    }
    case "song": {
      const s = await songForAi(user, viewing.id, seen);
      return s ? { label: `曲「${s.title}」`, data: { viewingSong: s }, seen } : hidden;
    }
    case "repo": {
      const c = await collectionForAi(user, viewing.id, seen);
      return c ? { label: `レポ「${c.name}」`, data: { viewingReportCollection: c }, seen } : hidden;
    }
    case "entity": {
      const e = await getEntityById(viewing.id, user.clearance);
      if (!e) return hidden;
      return { label: e.canonicalName, data: { viewingEntity: { type: e.type, name: e.canonicalName } }, seen };
    }
  }
}

/** 本文のエディタが無い企画の画面で「書いて」と頼まれたときの案内 */
function writingNote(hasArticle: boolean, template: ArticleTemplate | null): string {
  if (hasArticle) return "いまの画面には本文のエディタが無い。本文のことを頼まれたら、この企画の作業台で記事を開いてから頼むよう案内する";
  if (!template) return "まだ記事が無い。本文を書いてと頼まれたら、作業台でテンプレートを選ぶと本文のエディタが出て、ここで書けると案内する";
  if (getTemplate(template)?.needsAi) return "まだ記事が無い。本文を書いてと頼まれたら、この企画の作業台を開けばエディタが出て、ここで書けると案内する";
  return "まだ記事が無い。この種類の記事の最初の本文は、素材から機械が組む。本文を書いてと頼まれたら、素材がそろったら作業台のボタンで記事を作り、その後ならここで直せると案内する";
}
