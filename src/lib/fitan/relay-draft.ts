import { withSession } from "@/lib/db";
import { getTemplate } from "@/lib/article-workflow/templates";
import { MAX_BODY_CHARS } from "./limits";
import type { FitanUser } from "./config";
import type { Target } from "./paths";
import { saysWords } from "./relay-rules";
import type { StudioViewing } from "./types";

/**
 * Discord で下書きを頼まれたときの、作業台の本文 (docs/discord-fitan-design.md の 7)。
 *
 * 本文は**保存してあるもの**を読む。案はペーンの会話に残すだけで、本文には入れない。作業台を開くとペーンに並び、
 * 人が 1 つずつ選んで入れる。画面で保存していない変更があっても、案の場所は行の中身で探すのでずれない
 */
export async function draftViewing(user: FitanUser, target: Target | null): Promise<StudioViewing | null> {
  if (target?.kind !== "dossier" && target?.kind !== "article") return null;
  const byArticle = target.kind === "article" ? { articles: { some: { shortId: target.id } } } : { id: target.id };
  const d = await withSession(user, (tx) =>
    tx.dossier.findFirst({
      where: byArticle,
      select: {
        id: true, articleTemplate: true, meetGreet: { select: { id: true } }, live: { select: { id: true } },
        articles: { ...(target.kind === "article" ? { where: { shortId: target.id } } : {}), take: 2, select: { id: true, body: true, sources: { where: { sourceNo: { not: null } }, select: { sourceNo: true, assetId: true } } } },
      },
    }),
  );
  // 記事が 2 本以上あると、どちらの本文か決められない
  if (!d || d.articles.length > 1) return null;
  const [article] = d.articles;
  const template = d.articleTemplate ?? (d.meetGreet ? "meetgreet" : d.live ? "live" : null);
  // 記事がまだ無い企画に本文のエディタが出るのは、AI が書く種類だけ。ほかは機械が組む
  if (!template || (!article && !getTemplate(template)?.needsAi)) return null;
  if ((article?.body.length ?? 0) > MAX_BODY_CHARS) return null;
  return {
    kind: "studio", dossierId: d.id, articleId: article?.id ?? null, body: article?.body ?? "", selection: null,
    citations: (article?.sources ?? []).map((s) => ({ no: s.sourceNo!, assetId: s.assetId })),
  };
}

/** 「夏の海」の企画、のように題を言っているか。見つからなければ、直前に触った企画のことにしない */
export const namesDossier = (text: string) => /[」』]の?\s*(?:企画|記事|下書き|本文|草稿)/.test(text.normalize("NFKC"));

/** 頼みの文に題が書いてある自分の企画。`many` は 2 つ以上に当たった */
export async function dossierNamed(user: FitanUser, text: string): Promise<{ target: Target | null; many: boolean }> {
  const mine = await withSession(user, (tx) => tx.dossier.findMany({ where: { ownerId: user.id }, orderBy: { updatedAt: "desc" }, take: 500, select: { id: true, title: true } }));
  const named = mine.filter((d) => saysWords(text, d.title));
  // 「冬の散歩」と「冬の散歩 2」のように、題が題に含まれるときは長いほう
  const best = named.filter((d) => !named.some((o) => o !== d && o.title.length > d.title.length && saysWords(o.title, d.title)));
  return { target: best.length === 1 ? { kind: "dossier", id: best[0].id } : null, many: best.length > 1 };
}
