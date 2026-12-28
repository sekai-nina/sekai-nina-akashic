import * as z from "zod";
import { PlaceCertainty, type Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { assertNoCopy } from "./copy";
import { assertSeen, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type OpContext, type OpUser } from "./define";
import { aliasesOf, assertNotEditing, findPlace, lockPlace, metaOf, placeHref, placeOnSite, type PlaceRow } from "./places";
import { backupLater } from "./tags";
import { pointsAsset, pointsTarget } from "./picked";
import { ASSET_IDS, assertDossierAsked, assertStillEditable, audit, editableDossier, WRITERS } from "./write";

/**
 * 聖地の残り (docs/fitan-pane-design.md の 16): 別名・つながりを外す・確かさ。
 * どれも戻せるので聞かずにする。**公開中の記事が絡むときだけ確認カード。** 公開範囲は渡さない (places.ts と同じ)。
 */
const UNDO_NOTE = "押しただけでは、サイトは変わりません。押したあとも「元に戻す」で戻せます。";
const ARTICLE = { id: true, shortId: true, title: true, draft: true, dirty: true, editedAt: true, updatedAt: true } as const;
type ArticleRow = Prisma.ArticleGetPayload<{ select: typeof ARTICLE }>;

const isLive = async (user: OpUser, articleId: string) => (await withSession(user, (tx) => tx.article.count({ where: { id: articleId, draft: false } }))) > 0;

/** 記事を「送っていない変更あり」にし、戻すための前後の印を返す */
async function touchArticle(tx: TransactionClient, a: ArticleRow) {
  const after = await tx.article.update({ where: { id: a.id }, data: { dirty: true, editedAt: new Date() }, select: { updatedAt: true } });
  return { id: a.id, dirty: a.dirty, editedAt: a.editedAt?.toISOString() ?? null, updatedAt: after.updatedAt.toISOString() };
}
type Mark = Awaited<ReturnType<typeof touchArticle>>;

/** 変えたあと push も編集もしていなければ前の印に、そうでなければ「送っていない変更あり」にする */
async function restoreMark(tx: TransactionClient, m: Mark) {
  const now = await tx.article.findUnique({ where: { id: m.id }, select: { updatedAt: true, dirty: true } });
  if (!now) throw new OpError("その記事はもうありません");
  const untouched = now.dirty && now.updatedAt.toISOString() === m.updatedAt;
  await tx.article.update({ where: { id: m.id }, data: untouched ? { dirty: m.dirty, editedAt: m.editedAt ? new Date(m.editedAt) : null } : { dirty: true, editedAt: new Date() } });
}

async function findArticle(ctx: OpContext, tx: TransactionClient, shortId: string): Promise<ArticleRow> {
  assertSeen(ctx, "articles", [shortId]);
  const a = await tx.article.findUnique({ where: { shortId }, select: ARTICLE });
  if (!a) throw new OpError("その記事は見つかりません");
  assertNotEditing(ctx, [shortId]);
  return a;
}

/** 会話に出ただけの別の記事・企画・素材を変えないように、頼んだ人が指したものかを見る (`place.link` と同じ) */
function assertAsked(ctx: OpContext, i: { articleId?: string; dossierId?: string; assetIds?: string[] }) {
  assertSeen(ctx, "assets", i.assetIds ?? []);
  assertSeen(ctx, "articles", i.articleId ? [i.articleId] : []);
  assertSeen(ctx, "dossiers", i.dossierId ? [i.dossierId] : []);
  if (i.articleId && !pointsTarget(ctx.pointed, ctx.said, "articles", i.articleId, ctx.seen.articles.get(i.articleId)!.title)) throw new OpError("頼んだ人が言っていない記事です。記事の題名を書いて、どれか聞いてください");
  if (i.dossierId) assertDossierAsked(ctx, i.dossierId);
  if (i.assetIds && !/素材|写真|画像|動画|音声|ブログ|トーク/.test(ctx.said) && i.assetIds.some((id) => !pointsAsset(ctx.pointed, ctx.said, id, ctx.seen.assets.get(id)!.title))) throw new OpError("頼んだ人が指していない素材です。どの素材から外すか聞いてください");
}

// ---------- 別名 ----------

const ALIAS = z.string().trim().min(1).max(80);
const ALIASES = z
  .object({ placeId: ID, add: z.array(ALIAS).max(10).default([]), remove: z.array(ALIAS).max(10).default([]) })
  .refine((i) => i.add.length + i.remove.length > 0, "足すか外す別名を入れてください");

function nextAliases(p: PlaceRow, i: z.output<typeof ALIASES>) {
  const before = aliasesOf(p);
  const missing = i.remove.filter((a) => !before.includes(a));
  if (missing.length) throw new OpError(`その別名はありません: ${missing.join("、")}。今の別名: ${before.join("、") || "なし"}`);
  const after = [...new Set([...before.filter((a) => !i.remove.includes(a)), ...i.add])].filter((a) => a !== p.entity.canonicalName);
  if (JSON.stringify(before) === JSON.stringify(after)) throw new OpError(`もう、そのとおりです。今の別名: ${before.join("、") || "なし"}`);
  return { before, after };
}

export const editAliasesOp = defineOp({
  name: "place.aliases",
  tool: "edit_place_aliases",
  label: "聖地の別名を足す・外す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "add", "remove"],
  about: "place",
  area: "place",
  step: "聖地の別名を直しています",
  description: "登録済みの聖地の別名 (略称・別の書き方。検索に使い、サイトには出ない) を足す・外す。頼んだ人が言った別名だけを使う。聖地の名前そのものを変えるなら edit_place。",
  input: ALIASES,
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const p = await withSession(ctx.user, (tx) => findPlace(ctx, tx, i.placeId));
    const { before, after } = nextAliases(p, i);
    return { title: "聖地の別名を直しますか？", button: "直す", rows: [{ label: "聖地", lines: [p.entity.canonicalName], strong: true }, { label: "別名", lines: [`今: ${before.join("、") || "（なし）"}`, `あと: ${after.join("、") || "（なし）"}`] }], note: UNDO_NOTE, href: placeHref(p.id), state: { before } };
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      assertSeen(ctx, "places", [i.placeId]);
      await lockPlace(tx, i.placeId);
      const p = await findPlace(ctx, tx, i.placeId);
      const { before, after } = nextAliases(p, i);
      await tx.entity.update({ where: { id: p.entityId }, data: { aliases: after } });
      await ctx.record(tx, { summary: `聖地「${p.entity.canonicalName}」の別名を直しました\n${after.join("、") || "（なし）"}`, href: placeHref(p.id), count: 1, before: { aliases: before }, after: { placeId: p.id, entityId: p.entityId, aliases: after } });
      await audit(tx, ctx, "place.aliases", "Place", p.id, { before, after });
      return { ok: true, aliases: after };
    });
  },
  async undo(tx, _user, saved) {
    const { aliases } = saved.before as { aliases: string[] };
    const s = saved.after as { placeId: string; entityId: string; aliases: string[] };
    await lockPlace(tx, s.placeId);
    const now = await tx.entity.findUnique({ where: { id: s.entityId }, select: { aliases: true } });
    if (!now || JSON.stringify(now.aliases) !== JSON.stringify(s.aliases)) throw new OpError("直したあとで別名が書き換えられているので戻せません");
    await tx.entity.update({ where: { id: s.entityId }, data: { aliases } });
  },
});

// ---------- つながりを外す ----------

const UNLINK = z
  .object({ placeId: ID, assetIds: ASSET_IDS.optional(), articleId: ID.optional().describe("記事の shortId"), dossierId: ID.optional() })
  .refine((i) => !!i.assetIds || !!i.articleId || !!i.dossierId, "外す素材・記事・企画を入れてください");
type Unlink = z.output<typeof UNLINK>;

async function linksOf(ctx: OpContext, tx: TransactionClient, p: PlaceRow, i: Unlink) {
  assertSeen(ctx, "assets", i.assetIds ?? []);
  if (i.dossierId) assertSeen(ctx, "dossiers", [i.dossierId]);
  const article = i.articleId ? await findArticle(ctx, tx, i.articleId) : null;
  const dossier = i.dossierId ? await editableDossier(tx, ctx.user, i.dossierId) : null;
  const [assets, visit, candidates] = await Promise.all([
    i.assetIds ? tx.assetEntity.findMany({ where: { entityId: p.entityId, assetId: { in: i.assetIds } }, include: { asset: { select: { title: true } } }, orderBy: { id: "asc" } }) : [],
    article ? tx.articlePlace.findUnique({ where: { articleId_placeId: { articleId: article.id, placeId: p.id } } }) : null,
    dossier ? tx.dossierPlaceCandidate.findMany({ where: { dossierId: dossier.id, placeId: p.id }, orderBy: { id: "asc" } }) : [],
  ]);
  const count = assets.length + (visit ? 1 : 0) + candidates.length;
  if (!count) throw new OpError(`「${p.entity.canonicalName}」は、そこにはつながっていません`);
  return {
    assets, visit, candidates, article, count,
    onSite: !!visit && !article!.draft && isPublishablePlace(p),
    lines: [
      ...(assets.length === 1 ? [`素材「${assets[0].asset.title || "題名なし"}」`] : assets.length ? [`素材 ${assets.length} 件`] : []),
      ...(visit ? [`記事「${article!.title}」`] : []),
      ...(candidates.length ? [`企画「${dossier!.title}」`] : []),
    ],
  };
}

interface Unlinked {
  assets: { id: string; assetId: string; entityId: string; roleLabel: string | null; createdAt: string }[];
  visit: { id: string; articleId: string; placeId: string; sortOrder: number; certainty: PlaceCertainty; certaintyNote: string; createdAt: string } | null;
  candidates: Record<string, unknown>[];
  dossierId: string | null;
  mark: Mark | null;
}

export const unlinkPlaceOp = defineOp({
  name: "place.unlink",
  tool: "unlink_place",
  label: "聖地を素材・記事・企画から外す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["remove"],
  about: "place",
  area: "place",
  step: "聖地のつながりを外しています",
  description: "登録済みの聖地を、素材・記事・企画から外す (聖地の登録は残る)。公開中の記事から外すときは確認カードが出る。聖地の登録そのものを消すなら prepare_place_delete。",
  input: UNLINK,
  count: (i) => (i.assetIds?.length ?? 0) + (i.articleId ? 1 : 0) + (i.dossierId ? 1 : 0),
  async resolve(ctx, i) {
    assertAsked(ctx, i);
    return i;
  },
  async bulk(ctx, i): Promise<CardDraft> {
    return withSession(ctx.user, async (tx) => {
      const p = await findPlace(ctx, tx, i.placeId);
      const l = await linksOf(ctx, tx, p, i);
      return {
        title: l.onSite ? "公開中の記事から聖地を外しますか？" : `聖地のつながりを ${l.count} 件外しますか？`,
        button: "外す",
        rows: [
          { label: "聖地", lines: [p.entity.canonicalName, metaOf(p)], strong: true },
          { label: "外す所", lines: [...(l.visit ? [`記事「${l.article!.title}」`] : []), ...titleLines(l.assets.map((a) => `素材「${a.asset.title || "題名なし"}」`)), ...l.lines.filter((x) => x.startsWith("企画"))] },
          ...(l.onSite ? [{ label: "一緒に起きること", lines: ["記事を次に push すると、サイトの聖地マップからこの記事の分が消えます。本文にある場所のカードは残ります"], warn: true }] : []),
        ],
        note: UNDO_NOTE,
        href: placeHref(p.id),
        state: { ids: [...l.assets, ...l.candidates].map((x) => x.id), visit: l.visit?.id ?? null },
        exposes: l.onSite,
      };
    });
  },
  async run(ctx, i) {
    const result = await withSession(ctx.user, async (tx) => {
      assertSeen(ctx, "places", [i.placeId]);
      await lockPlace(tx, i.placeId);
      const p = await findPlace(ctx, tx, i.placeId);
      const l = await linksOf(ctx, tx, p, i);
      if (l.onSite && !ctx.confirmed) throw new NeedsConfirm();
      await tx.assetEntity.deleteMany({ where: { id: { in: l.assets.map((a) => a.id) } } });
      if (l.visit) await tx.articlePlace.delete({ where: { id: l.visit.id } });
      await tx.dossierPlaceCandidate.deleteMany({ where: { id: { in: l.candidates.map((c) => c.id) } } });
      const mark = l.visit && isPublishablePlace(p) ? await touchArticle(tx, l.article!) : null;
      await ctx.record(tx, {
        summary: `「${p.entity.canonicalName}」を${l.lines.join("、")}から外しました${l.onSite ? "\n記事を次に push すると、サイトも変わります" : ""}`,
        href: placeHref(p.id),
        count: l.count,
        before: { assets: l.assets.map(({ asset: _, ...a }) => a), visit: l.visit, candidates: l.candidates, dossierId: i.dossierId ?? null, mark },
        after: { placeId: p.id },
      });
      await audit(tx, ctx, "place.unlink", "Place", p.id, { assetIds: l.assets.map((a) => a.assetId), articleId: i.articleId ?? null, dossierId: i.dossierId ?? null });
      return { ok: true, removed: l.lines };
    });
    backupLater(i.assetIds ?? []);
    return result;
  },
  async undoExposes(user, saved) {
    const { visit } = saved.before as Unlinked;
    return (!!visit && (await isLive(user, visit.articleId))) || placeOnSite(user, (saved.after as { placeId: string }).placeId);
  },
  async undo(tx, user, saved) {
    const s = saved.before as Unlinked;
    const { placeId } = saved.after as { placeId: string };
    await lockPlace(tx, placeId);
    if (!(await tx.place.count({ where: { id: placeId } }))) throw new OpError("この聖地はもうありません");
    if (s.candidates.length) await assertStillEditable(tx, user, s.dossierId!);
    const back = await tx.asset.count({ where: { id: { in: s.assets.map((a) => a.assetId) } } });
    if (back !== s.assets.length) throw new OpError("外した素材がもう無いか、見られなくなっているので戻せません");
    // 外したあとでつなぎ直してあれば、そのままにする
    await tx.assetEntity.createMany({ data: s.assets, skipDuplicates: true });
    if (s.candidates.length && !(await tx.dossierPlaceCandidate.count({ where: { dossierId: s.dossierId!, placeId } }))) {
      await tx.dossierPlaceCandidate.createMany({ data: s.candidates as unknown as Prisma.DossierPlaceCandidateCreateManyInput[] });
    }
    if (s.visit) {
      if (!(await tx.article.count({ where: { id: s.visit.articleId } }))) throw new OpError("その記事はもうありません");
      await tx.articlePlace.createMany({ data: [s.visit], skipDuplicates: true });
      if (s.mark) await restoreMark(tx, s.mark);
    }
    backupLater(s.assets.map((a) => a.assetId));
  },
});

// ---------- 確かさ (確定・ほぼ確定) ----------

const CERTAINTY = z
  .object({ placeId: ID, articleId: ID.optional().describe("記事の shortId"), dossierId: ID.optional(), likely: z.boolean().describe("true=ほぼ確定、false=確定"), reason: z.string().trim().max(300).optional().describe("ほぼ確定の理由。サイトに出る") })
  .refine((i) => !i.articleId !== !i.dossierId, "articleId か dossierId のどちらか 1 つを入れてください")
  .refine((i) => !i.likely || !!i.reason, "ほぼ確定にするときは、頼んだ人が言った理由を reason に入れてください");
type Certainty = z.output<typeof CERTAINTY>;
type Visit = { certainty: PlaceCertainty; certaintyNote: string };
const show = (v: Visit) => (v.certainty === "likely" ? `ほぼ確定（${v.certaintyNote || "理由なし"}）` : "確定");

async function visitOf(ctx: OpContext, tx: TransactionClient, i: Certainty) {
  await assertNoCopy(ctx, "理由", i.reason);
  const p = await findPlace(ctx, tx, i.placeId);
  const article = i.articleId ? await findArticle(ctx, tx, i.articleId) : null;
  if (i.dossierId) assertSeen(ctx, "dossiers", [i.dossierId]);
  const dossier = i.dossierId ? await editableDossier(tx, ctx.user, i.dossierId) : null;
  const row = article
    ? await tx.articlePlace.findUnique({ where: { articleId_placeId: { articleId: article.id, placeId: p.id } } })
    : await tx.dossierPlaceCandidate.findFirst({ where: { dossierId: dossier!.id, placeId: p.id } });
  if (!row) throw new OpError(`「${p.entity.canonicalName}」は、そこにはつながっていません`);
  const before: Visit = { certainty: row.certainty, certaintyNote: row.certaintyNote };
  const after: Visit = { certainty: i.likely ? PlaceCertainty.likely : PlaceCertainty.confirmed, certaintyNote: i.likely ? i.reason! : "" };
  if (JSON.stringify(before) === JSON.stringify(after)) throw new OpError(`もう「${show(before)}」です`);
  return { p, article, row, before, after, where: article ? `記事「${article.title}」` : `企画「${dossier!.title}」`, onSite: !!article && !article.draft && isPublishablePlace(p) };
}
/** 記事の行の ID は、編集画面で保存すると変わるので使わない */
type VisitKey = { articleId: string; placeId: string } | { id: string };
const writeVisit = (tx: TransactionClient, key: VisitKey, now: Visit, next: Visit) =>
  "articleId" in key ? tx.articlePlace.updateMany({ where: { ...key, ...now }, data: next }) : tx.dossierPlaceCandidate.updateMany({ where: { ...key, ...now }, data: next });

export const setCertaintyOp = defineOp({
  name: "place.certainty",
  tool: "set_place_certainty",
  label: "記事・企画の聖地を「確定」「ほぼ確定」にする",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "mark"],
  about: "place",
  area: "place",
  step: "聖地の確かさを直しています",
  description: "記事か企画につないである聖地を「確定」か「ほぼ確定」にする。ほぼ確定の理由は、頼んだ人が言ったことだけを書く (サイトに出る)。公開中の記事なら確認カードが出る。",
  input: CERTAINTY,
  count: () => 1,
  async resolve(ctx, i) {
    assertAsked(ctx, i);
    return i;
  },
  async bulk(ctx, i): Promise<CardDraft> {
    return withSession(ctx.user, async (tx) => {
      const v = await visitOf(ctx, tx, i);
      return {
        title: "聖地の確かさを直しますか？", button: "直す",
        rows: [{ label: "聖地", lines: [v.p.entity.canonicalName], strong: true }, { label: "つないである所", lines: [v.where] }, { label: "確かさ", lines: [`今: ${show(v.before)}`, `あと: ${show(v.after)}`] }, ...(v.onSite ? [{ label: "一緒に起きること", lines: ["記事を次に push すると、サイトに出ます"] }] : [])],
        note: UNDO_NOTE, href: placeHref(v.p.id), state: { id: v.row.id, before: v.before }, exposes: v.onSite,
      };
    });
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      const v = await visitOf(ctx, tx, i);
      if (v.onSite && !ctx.confirmed) throw new NeedsConfirm();
      const key: VisitKey = v.article ? { articleId: v.article.id, placeId: v.p.id } : { id: v.row.id };
      if (!(await writeVisit(tx, key, v.before, v.after)).count) throw new OpError("いま書き換えられました。もう一度頼んでください");
      const mark = v.article && isPublishablePlace(v.p) ? await touchArticle(tx, v.article) : null;
      await ctx.record(tx, { summary: `${v.where}の「${v.p.entity.canonicalName}」を「${show(v.after)}」にしました`, href: placeHref(v.p.id), count: 1, before: { visit: v.before, mark }, after: { key, dossierId: i.dossierId ?? null, visit: v.after } });
      await audit(tx, ctx, "place.certainty", "Place", v.p.id, { articleId: i.articleId ?? null, dossierId: i.dossierId ?? null, before: v.before, after: v.after });
      return { ok: true, now: show(v.after) };
    });
  },
  async undoExposes(user, saved) {
    const { key } = saved.after as { key: VisitKey };
    return "articleId" in key && isLive(user, key.articleId);
  },
  async undo(tx, user, saved) {
    const b = saved.before as { visit: Visit; mark: Mark | null };
    const a = saved.after as { key: VisitKey; dossierId: string | null; visit: Visit };
    if (a.dossierId) await assertStillEditable(tx, user, a.dossierId);
    if (!(await writeVisit(tx, a.key, a.visit, b.visit)).count) throw new OpError("直したあとで書き換えたか外したので戻せません");
    if (b.mark) await restoreMark(tx, b.mark);
  },
});
