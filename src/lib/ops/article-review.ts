import * as z from "zod";
import { intentsOf } from "@/lib/fitan/intents";
import { hitokotoNeedsCheck, hitokotoState } from "@/lib/articles/hitokoto";
import { markArticleReviewed } from "@/lib/domain/articles";
import { ARTICLE_REVIEW_LABELS, HITOKOTO_STATE_LABELS, normalizeText } from "@/lib/utils";
import { assertNotEditing, checkedRows, loadArticles, SHORT_ID, titleOf } from "./article";
import { assertSeen, CardStale, defineOp, OpError, type CardDraft, type CardResult, type OpContext } from "./define";

/**
 * 記事を「確認済み」にする (docs/fitan-pane-design.md の 15)。
 *
 * この印は「人が読んだ」という意味で、AI が書いた記事をサイトに出せるようにする唯一の関門。そのため:
 * - **AI の判断では付けない。** 頼んだ人が「確認済みにして」と書き、記事を名指ししたとき (画面で開いているか、題名を書いた) だけカードを出す
 * - すぐ実行せず、確認カードにする。押すことを「読んだ」の代わりにするので、まだ確かめていない所を先に見せる
 * - 1 回に 1 本
 */
const key = (s: string) => normalizeText(s).replace(/[\s「」『』"'（）()\[\]・、。!！?？]/g, "");

/** 頼んだ人がこの記事を名指ししたか */
export function isNamed(ctx: Pick<OpContext, "said" | "onScreen">, a: { shortId: string; title: string; path: string }): boolean {
  if (ctx.onScreen.includes(a.shortId) || ctx.said.includes(a.shortId)) return true;
  const said = key(ctx.said);
  return [key(titleOf(a)), key(chosen(a))].some((t) => t.length > 0 && said.includes(t));
}

/** 選ぶボタンに出す題名。押した文がそのまま頼みになるので、`isNamed` もこれで照らす */
const chosen = (a: { title: string; path: string }) => titleOf(a).replace(/[\[\]\n]/g, "").slice(0, 40);

const UNSURE = /[^\n。]{0,30}[（(]要確認[^）)]{0,40}[）)]/g;

export const reviewArticleOp = defineOp({
  name: "article.review",
  tool: "prepare_article_review",
  label: "記事を確認済みにする",
  risk: "confirm",
  roles: ["admin"],
  intents: ["review"],
  notWhileWriting: true,
  step: "確認が残っていないか見ています",
  description:
    "AI が書いた記事の「未確認」の印を外し、「確認済み」にする確認カードを出す。印は人が読んだという意味なので、頼んだ人が記事を名指しして「確認済みにして」と言ったときだけ使う。" +
    "公開や push を頼まれただけなら使わない。1 回に 1 本。",
  input: z.object({ shortId: SHORT_ID }),
  async prepare(ctx, i): Promise<CardDraft> {
    // 「はい」や、ふぃたんの返事にあった「確認済み」の語では付けない。頼んだ人が自分で書いた (選ぶボタンを押した) ときだけ
    if (!ctx.confirmed && !intentsOf(ctx.said).has("review")) throw new OpError("頼んだ人の文に「確認済みにして」がありません");
    assertSeen(ctx, "articles", [i.shortId]);
    const [a] = await loadArticles([i.shortId]);
    if (!ctx.confirmed && !isNamed(ctx, a)) {
      throw new OpError(`どの記事かを、頼んだ人が名指ししていません。[[choice:「${chosen(a)}」を確認済みにして]] を出して、選んでもらってください`);
    }
    const waits = hitokotoNeedsCheck(a);
    if (!a.needsReview && !waits) throw new OpError(`「${titleOf(a)}」は、もう確認済みです`);
    assertNotEditing(ctx, a.shortId);
    const unsure = [...a.body.matchAll(UNSURE)].map((m) => m[0].trim());
    return {
      title: "この記事を「確認済み」にしますか？",
      button: "読んだので、確認済みにする",
      rows: [
        { label: "記事", lines: [titleOf(a)], strong: true },
        { label: "今", lines: [`${a.needsReview ? ARTICLE_REVIEW_LABELS.needsReview : `ひとことが${hitokotoState(a) === "stale" ? "古いかもしれない" : "未確認"}`} → ${ARTICLE_REVIEW_LABELS.reviewed}`] },
        // 一緒に確認したことになるので、カードで必ず見せる
        ...(waits ? [{ label: "ひとこと", lines: [a.hitokoto ? `「${a.hitokoto}」` : HITOKOTO_STATE_LABELS.none], strong: true }] : []),
        ...(unsure.length ? [{ label: `「要確認」が残っている所 ${unsure.length}`, lines: unsure.slice(0, 5), warn: true }] : []),
        ...(await checkedRows(ctx, [a], "")),
        { label: "一緒に起きること", lines: [a.needsReview ? "公開・push ができるようになります。いまは、まだ何も送りません" : "次に push したとき、このひとことがサイトに出ます。いまは、まだ何も送りません"] },
      ],
      note: "人が読んだという印です。まだなら、先に記事を開いて読んでください。画面からこの印は付け直せません。",
      href: `/articles/${a.shortId}`,
      state: { updatedAt: a.updatedAt.toISOString() },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    // カードを作り直してから印を付けるまでに保存された本文は、まだ読まれていない
    const { updatedAt } = draft.state as { updatedAt: string };
    const r = await markArticleReviewed(i.shortId, { id: ctx.user.id }, new Date(updatedAt));
    if (!r.ok || !r.changed) throw new CardStale();
    return {
      title: "確認済みにしました",
      rows: draft.rows.slice(0, 1),
      note: "公開するときは、「公開して」と頼むと確認カードが出ます。",
      href: `/articles/${i.shortId}`,
    };
  },
});
