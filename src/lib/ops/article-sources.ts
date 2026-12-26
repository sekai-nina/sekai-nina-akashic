import * as z from "zod";
import { ArticleSourceStatus } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { unreferencedSourceIds } from "@/lib/articles/footnotes";
import { afterArticleSourcesAdded, afterArticleSourcesUndone } from "@/lib/domain/article-dossier-sync";
import { createPendingAssetSources, removePendingArticleSources, removeUnreferencedArticleSources } from "@/lib/domain/articles";
import { assertNotEditing, SHORT_ID, titleOf } from "./article";
import { assertSeen, CardStale, defineOp, ID, OpError, titleLines, type CardDraft, type CardResult, type CardRow } from "./define";
import { ASSET_IDS, audit, visibleAssets, WRITERS } from "./write";

/**
 * 記事の出典の足し引き (docs/fitan-pane-design.md の 15)。
 *
 * - 足すのは「未反映」の行だけで、サイトにも push の中身にも出ない → すぐ実行
 * - 外すのは、企画のアイテムと「使わない」の印まで一緒に変わり、元どおりに戻せない → 確認カード
 * - 「反映済み」にする (= サイトに出すと決める) 操作は渡さない。記事のページで人がする
 */
const loadArticle = async (tx: TransactionClient, shortId: string) => {
  const a = await tx.article.findUnique({ where: { shortId }, select: { id: true, shortId: true, title: true, path: true, body: true, draft: true, dossierId: true, updatedAt: true } });
  if (!a) throw new OpError("その記事は見つかりません");
  return a;
};
const href = (shortId: string) => `/articles/${shortId}`;

async function freshSources(tx: TransactionClient, i: { shortId: string; assetIds: string[] }) {
  const article = await loadArticle(tx, i.shortId);
  const assets = await visibleAssets(tx, i.assetIds);
  const has = new Set((await tx.articleSource.findMany({ where: { articleId: article.id, assetId: { in: i.assetIds } }, select: { assetId: true } })).map((s) => s.assetId));
  return { article, fresh: assets.filter((a) => !has.has(a.id)), already: has.size };
}

const Added = z.object({ articleId: z.string(), title: z.string(), at: z.string(), sources: z.array(z.object({ id: z.string(), assetId: z.string(), label: z.string() })) });

export const addSourcesOp = defineOp({
  name: "article.addSources",
  tool: "add_article_sources",
  label: "記事の出典に素材を足す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add", "tag"],
  about: "source",
  notWhileWriting: true,
  step: "記事の出典に足しています",
  description:
    "Akashic の素材を、記事の出典の候補 (未反映) に足す。頼んだ人が「この記事の出典に足して」と言ったときだけ使う。もう出典にあるものは飛ばす。" +
    "本文には番号が付かず、サイトにも出ない。記事の企画にも同じ素材が入る。",
  input: z.object({ shortId: SHORT_ID, assetIds: ASSET_IDS }),
  count: (i) => i.assetIds.length,
  async bulk(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "articles", [i.shortId]);
    assertSeen(ctx, "assets", i.assetIds);
    return withSession(ctx.user, async (tx) => {
      const { article, fresh, already } = await freshSources(tx, i);
      if (!fresh.length) throw new OpError(`もう全部、「${titleOf(article)}」の出典にあります`);
      return {
        title: `記事の出典に ${fresh.length} 件足しますか？`,
        button: `${fresh.length} 件足す`,
        rows: [
          { label: "記事", lines: [titleOf(article)], strong: true },
          ...(already ? [{ label: "飛ばすもの", lines: [`もう出典にある ${already} 件`] }] : []),
          { label: "素材", lines: titleLines(fresh.map((a) => a.title || "(題名なし)")) },
        ],
        note: "未反映の候補として足します。サイトには出ません。押したあとも「元に戻す」で戻せます。",
        href: href(article.shortId),
        state: { assetIds: fresh.map((a) => a.id) },
      };
    });
  },
  async run(ctx, i) {
    assertSeen(ctx, "articles", [i.shortId]);
    assertSeen(ctx, "assets", i.assetIds);
    const at = new Date().toISOString();
    const r = await withSession(ctx.user, async (tx) => {
      const { article, fresh, already } = await freshSources(tx, i);
      if (!fresh.length) return { article, added: [], already };
      const added = await createPendingAssetSources(tx, article.id, fresh, ctx.user.clearance);
      await ctx.record(tx, {
        summary: `「${titleOf(article)}」の出典に ${added.length} 件足しました\n未反映の候補です。本文とサイトは変わりません`,
        href: href(article.shortId),
        count: added.length,
        after: { articleId: article.id, title: titleOf(article), at, sources: added.map((s) => ({ id: s.id, assetId: s.assetId!, label: s.label })) } satisfies z.infer<typeof Added>,
      });
      await audit(tx, ctx, "article.source.add", "Article", article.id, { articleId: article.id, assetIds: fresh.map((a) => a.id) });
      return { article, added, already };
    });
    // 記事の企画にも写す (画面から足したときと同じ)。出典を書いたあとに呼ぶ決まり
    if (r.added.length) await afterArticleSourcesAdded(r.article.id, r.added, ctx.user.id);
    return { ok: true, added: r.added.length, alreadyIn: r.already, title: titleOf(r.article), onSite: false };
  },
  async undo(tx, _user, saved) {
    const s = Added.parse(saved.after);
    const now = await tx.articleSource.findMany({ where: { id: { in: s.sources.map((x) => x.id) } }, select: { id: true, status: true, label: true, excerpt: true, note: true } });
    const before = new Map(s.sources.map((x) => [x.id, x]));
    if (now.some((r) => r.status !== ArticleSourceStatus.pending)) throw new OpError("足したあとで本文に反映されているので戻せません。記事の画面で直してください");
    if (now.some((r) => r.label !== before.get(r.id)!.label || r.excerpt !== "" || r.note !== "")) throw new OpError("足したあとで書き換えられているので戻せません。記事の画面で直してください");
    await tx.articleSource.deleteMany({ where: { id: { in: now.map((r) => r.id) }, status: ArticleSourceStatus.pending } });
  },
  async afterUndo(saved) {
    const s = Added.parse(saved.after);
    await afterArticleSourcesUndone(s.articleId, s.sources.map((x) => x.assetId), new Date(s.at));
  },
});

const REMOVE_INPUT = z.object({ shortId: SHORT_ID, sourceIds: z.array(ID).min(1).max(50).transform((ids) => [...new Set(ids)]) });

export const removeSourcesOp = defineOp({
  name: "article.removeSources",
  tool: "prepare_remove_article_sources",
  label: "記事から出典を外す",
  risk: "confirm",
  roles: ["admin"],
  intents: ["remove"],
  about: "source",
  notWhileWriting: true,
  step: "外す出典を確かめています",
  description:
    "記事から出典を外す確認カードを出す (素材そのものは消えない)。sourceIds は read_article の sources の id。" +
    "本文で番号を使っている出典は外せない (先に本文を直してもらう)。企画から素材を外すのは remove_from_dossier。",
  input: REMOVE_INPUT,
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "articles", [i.shortId]);
    assertNotEditing(ctx, i.shortId);
    return withSession(ctx.user, async (tx) => {
      const article = await loadArticle(tx, i.shortId);
      const all = await tx.articleSource.findMany({
        where: { articleId: article.id },
        orderBy: { sortOrder: "asc" },
        select: { id: true, sourceNo: true, status: true, label: true, url: true, asset: { select: { title: true } } },
      });
      const picked = all.filter((s) => i.sourceIds.includes(s.id));
      if (picked.length !== i.sourceIds.length) throw new OpError("この記事に無い出典が混ざっています。先に read_article で読み直してください");
      const free = new Set(unreferencedSourceIds(article.body, all.filter((s) => s.status !== ArticleSourceStatus.pending)));
      const name = (s: (typeof all)[number]) => `${s.sourceNo ? `[${s.sourceNo}] ` : ""}${s.label || s.asset?.title || s.url || "(題名なし)"}`;
      const pending = picked.filter((s) => s.status === ArticleSourceStatus.pending);
      const applied = picked.filter((s) => s.status !== ArticleSourceStatus.pending);
      const used = applied.filter((s) => !free.has(s.id));
      if (used.length) throw new OpError(`本文で使っている出典は外せません: ${used.slice(0, 5).map(name).join(" / ")}。先に本文の番号を消して保存してください`);
      const rows: CardRow[] = [
        { label: "記事", lines: [titleOf(article)], strong: true },
        { label: `外す出典 ${picked.length} 件`, lines: titleLines(picked.map(name)) },
        {
          label: "一緒に起きること",
          lines: [
            "記事の企画に入っている同じ素材も外れます（メモや抜粋を書いたものは残ります）",
            ...(applied.length ? [article.draft ? "記事に「送っていない変更」の印が付きます" : "記事に「送っていない変更」の印が付き、次に push するとサイトの出典からも消えます"] : ["サイトは変わりません"]),
          ],
        },
      ];
      return {
        title: "この記事から出典を外しますか？",
        button: `${picked.length} 件外す`,
        rows,
        note: "「元に戻す」はありません。素材そのものは残るので、また足せます。",
        href: href(article.shortId),
        state: { articleId: article.id, pending: pending.map((s) => s.id), applied: applied.map((s) => s.id), updatedAt: article.updatedAt.toISOString() },
      };
    });
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const s = draft.state as { articleId: string; pending: string[]; applied: string[]; updatedAt: string };
    if (s.applied.length) {
      const r = await removeUnreferencedArticleSources({ shortId: i.shortId, ids: s.applied, expectedUpdatedAt: new Date(s.updatedAt), actor: { id: ctx.user.id } }, ctx.user.clearance);
      if (!r.ok) throw new CardStale();
    }
    const pending = s.pending.length ? await removePendingArticleSources(s.articleId, s.pending, ctx.user.clearance) : 0;
    return { title: `出典を ${s.applied.length + pending} 件外しました`, rows: draft.rows.slice(0, 2), href: href(i.shortId) };
  },
});
