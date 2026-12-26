import * as z from "zod";
import type { Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { ANNIVERSARY_TOTAL_DAYS, AnniversaryInputError, assertLinks, countFilledDays, monthDayOf, normalizeAnniversary, sortByMonthDay } from "@/lib/domain/anniversaries";
import { normalizeText } from "@/lib/utils";
import { assertNoCopy } from "./copy";
import { assertSeen, CardStale, defineOp, ID, OpError, titleLines, type CardDraft, type CardResult, type CardRow, type OpContext, type OpUser } from "./define";
import { saidUrl } from "./picked";
import { SITE_GONE, SITE_LINK, SITE_NOTE } from "./site";
import { WRITERS } from "./write";

/**
 * 記念日 (docs/fitan-pane-design.md の 15)。下書きが無く、足した・直したものがそのまま次の組み直しでサイトに出るので、
 * 変更はすべて確認カードにする。
 */
const hrefOf = (id: string) => `/anniversaries/${id}`;
const LIST_SHOWN = 40;
const SELECT = {
  id: true, date: true, title: true, description: true, sourceUrl: true, assetId: true, articleId: true, classification: true,
  asset: { select: { title: true } },
  article: { select: { shortId: true, title: true } },
} satisfies Prisma.AnniversarySelect;
type Row = Prisma.AnniversaryGetPayload<{ select: typeof SELECT }>;

const forAi = (r: Row) => ({
  id: r.id, date: r.date, title: r.title, description: r.description, sourceUrl: r.sourceUrl,
  ...(r.asset && r.assetId ? { asset: { id: r.assetId, title: r.asset.title } } : {}),
  ...(r.article ? { article: r.article } : {}),
});

/** 開いている画面の記念日 */
export async function anniversaryForAi(user: OpUser, id: string, seen: OpContext["seen"]) {
  const r = await withSession(user, (tx) => tx.anniversary.findUnique({ where: { id }, select: SELECT }));
  if (!r) return null;
  seen.anniversaries.set(r.id, { title: r.title });
  return forAi(r);
}

export const listAnniversariesOp = defineOp({
  name: "anniversary.list",
  tool: "list_anniversaries",
  label: "記念日を見る",
  risk: "read",
  roles: WRITERS,
  notWhileWriting: true,
  step: "記念日を見ています",
  description: "公開サイトの記念日 (はじめて〇〇した日) を月日の順に返す。q は呼び名・説明の一部、monthDay は 05-11 の形 (月だけなら 05)。直す・消す前に、これで id を確かめる。",
  input: z.object({ q: z.string().trim().max(60).default(""), monthDay: z.string().regex(/^\d{2}(-\d{2})?$/).optional() }),
  async run({ user, seen }, i) {
    const all = sortByMonthDay(await withSession(user, (tx) => tx.anniversary.findMany({ select: SELECT })));
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const hit = all.filter((r) => (!i.monthDay || monthDayOf(r.date).startsWith(i.monthDay)) && words.every((w) => normalizeText(`${r.title} ${r.description} ${r.date}`).includes(w)));
    const shown = hit.slice(0, LIST_SHOWN);
    for (const r of shown) seen.anniversaries.set(r.id, { title: r.title });
    return {
      total: hit.length,
      filledDays: `${countFilledDays(all)} / ${ANNIVERSARY_TOTAL_DAYS} 日`,
      items: shown.map((r) => (shown.length > 5 ? { id: r.id, date: r.date, title: r.title } : forAi(r))),
    };
  },
});

const SAVE_INPUT = z
  .object({
    id: ID.optional().describe("直すときだけ。list_anniversaries の id"),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("はじめてその事があった日 (YYYY-MM-DD)"),
    title: z.string().trim().min(1).max(100).optional().describe("呼び名"),
    description: z.string().trim().max(1_000).optional(),
    assetId: z.string().max(64).optional().describe("元の素材。空なら外す"),
    article: z.string().max(64).optional().describe("つなぐ記事の shortId。空なら外す"),
    sourceUrl: z.string().trim().max(2_000).optional().describe("素材が無いときの出典の URL。空なら消す"),
  })
  .refine((i) => i.id || (i.date && i.title), "新しく足すときは date と title が要ります")
  .refine((i) => Object.entries(i).some(([k, v]) => k !== "id" && v !== undefined), "変える欄を渡してください");
type SaveInput = z.output<typeof SAVE_INPUT>;

async function find(tx: TransactionClient, ctx: OpContext, id: string, lock = false): Promise<Row> {
  assertSeen(ctx, "anniversaries", [id]);
  if (lock) await tx.$queryRaw`SELECT id FROM "Anniversary" WHERE id = ${id} FOR UPDATE`;
  const r = await tx.anniversary.findUnique({ where: { id }, select: SELECT });
  if (!r) throw new OpError("その記念日は見つかりません");
  return r;
}

async function guarded<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    throw e instanceof AnniversaryInputError ? new OpError(e.message) : e;
  }
}

/** 足す・直したあとの中身。画面のフォームと同じ検査を通す */
async function plan(tx: TransactionClient, ctx: OpContext, i: SaveInput, lock = false) {
  if (i.assetId) assertSeen(ctx, "assets", [i.assetId]);
  if (i.article) assertSeen(ctx, "articles", [i.article]);
  const now = i.id ? await find(tx, ctx, i.id, lock) : null;
  const article = i.article ? await tx.article.findUnique({ where: { shortId: i.article }, select: { id: true, title: true, draft: true } }) : null;
  if (i.article && !article) throw new OpError("その記事は見つかりません");
  if (now?.assetId && !now.asset) throw new OpError("元の素材の機密が上なので、ここでは直せません。記念日のページで直してください");
  const data = await guarded(() =>
    normalizeAnniversary(
      {
        date: i.date ?? now!.date,
        title: i.title ?? now!.title,
        description: i.description ?? now?.description,
        sourceUrl: i.sourceUrl ?? now?.sourceUrl,
        assetId: i.assetId ?? now?.assetId,
        articleId: i.article === undefined ? now?.articleId : (article?.id ?? null),
      },
      ctx.user.clearance,
    ),
  );
  await guarded(() => assertLinks(tx, data.assetId, data.articleId));
  const [asset, linked, sameDay] = await Promise.all([
    data.assetId ? tx.asset.findUnique({ where: { id: data.assetId }, select: { title: true } }) : null,
    data.articleId ? tx.article.findUnique({ where: { id: data.articleId }, select: { title: true, draft: true } }) : null,
    tx.anniversary.findMany({ where: { date: { endsWith: `-${monthDayOf(data.date)}` }, ...(now ? { id: { not: now.id } } : {}) }, select: { date: true, title: true }, orderBy: { date: "asc" } }),
  ]);
  return { now, data, asset, linked, sameDay };
}
type Fields = Pick<Row, "date" | "title" | "description" | "sourceUrl" | "assetId" | "articleId">;
const fieldsOf = (r: Fields): Fields => ({ date: r.date, title: r.title, description: r.description, sourceUrl: r.sourceUrl, assetId: r.assetId, articleId: r.articleId });
const stateOf = (r: Row | null) => ({ now: r && fieldsOf(r) });

export const saveAnniversaryOp = defineOp({
  name: "anniversary.save",
  tool: "prepare_anniversary",
  label: "記念日を足す・直す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["add", "create", "edit"],
  about: "anniversary",
  notWhileWriting: true,
  step: "記念日を確かめています",
  description:
    "記念日を足す (id なし)・直す (id あり。渡した欄だけが変わる) 確認カードを出す。date は、頼んだ人が言った日か、元の素材で確かめた日。素材から足すときは assetId も渡す。" +
    "description は頼んだ人が言ったこと・素材で確かめたことだけを短く書く (トークの文は写さない)。",
  input: SAVE_INPUT,
  async resolve(ctx, i) {
    if (i.sourceUrl && !saidUrl(ctx.said, i.sourceUrl)) throw new OpError("その URL は、頼んだ人の文にありません");
    await assertNoCopy(ctx, "記念日", [i.title, i.description].filter(Boolean).join("\n") || undefined);
    return i;
  },
  async prepare(ctx, i): Promise<CardDraft> {
    const { now, data, asset, linked, sameDay } = await withSession(ctx.user, (tx) => plan(tx, ctx, i));
    if (now && JSON.stringify(fieldsOf(now)) === JSON.stringify(fieldsOf(data))) throw new OpError("もう、そのとおりになっています");
    const row = (label: string, before: string | null | undefined, after: string | null, strong = false): CardRow[] => {
      if (!now) return after ? [{ label, lines: [after], strong }] : [];
      if ((before || null) === (after || null)) return strong ? [{ label, lines: [after || "（なし）"], strong }] : [];
      return [{ label, lines: [`今: ${before || "（なし）"}`, `あと: ${after || "（なし）"}`], strong }];
    };
    return {
      title: now ? "この記念日を直しますか？" : "この記念日を足しますか？",
      button: now ? "直す" : "足す",
      rows: [
        ...row("呼び名", now?.title, data.title, true),
        ...row("日付", now?.date, data.date, true),
        ...row("説明", now?.description, data.description),
        ...row("元の素材", now?.asset?.title, asset?.title ?? null),
        ...row("出典の URL", now?.sourceUrl, data.sourceUrl),
        ...row("記事", now?.article?.title, linked?.title ?? null),
        ...(linked?.draft ? [{ label: "気をつけること", lines: ["つなぐ記事は、まだ非公開です"], warn: true }] : []),
        ...(sameDay.length ? [{ label: "同じ月日", lines: titleLines(sameDay.map((r) => `${r.date} ${r.title}`), 5) }] : []),
      ],
      note: "記念日に下書きはありません。次にサイトが作り直されたときに、公開サイトに出ます。",
      href: now ? hrefOf(now.id) : "/anniversaries",
      state: stateOf(now),
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const id = await withSession(ctx.user, async (tx) => {
      const { now, data } = await plan(tx, ctx, i, true);
      if (JSON.stringify(stateOf(now)) !== JSON.stringify(draft.state)) throw new CardStale();
      const saved = now ? await tx.anniversary.update({ where: { id: now.id }, data }) : await tx.anniversary.create({ data: { ...data, classification: "internal" } });
      await tx.auditLog.create({ data: { actorId: ctx.user.id, action: now ? "anniversary.update" : "anniversary.create", targetType: "Anniversary", targetId: saved.id, metadata: { date: saved.date, title: saved.title, via: "fitan" } } });
      return saved.id;
    });
    return { title: i.id ? "記念日を直しました" : "記念日を足しました", rows: draft.rows.filter((r) => r.strong), note: SITE_NOTE, links: SITE_LINK, href: hrefOf(id) };
  },
});

export const deleteAnniversaryOp = defineOp({
  name: "anniversary.delete",
  tool: "prepare_anniversary_delete",
  label: "記念日を消す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["remove"],
  about: "anniversary",
  notWhileWriting: true,
  step: "記念日を確かめています",
  description: "記念日を消す確認カードを出す。1 回に 1 件。",
  input: z.object({ id: ID }),
  async prepare(ctx, i): Promise<CardDraft> {
    const r = await withSession(ctx.user, (tx) => find(tx, ctx, i.id));
    return {
      title: "この記念日を消しますか？",
      button: "消す",
      rows: [
        { label: "呼び名", lines: [r.title], strong: true },
        { label: "日付", lines: [r.date], strong: true },
        ...(r.description ? [{ label: "消える説明", lines: [r.description] }] : []),
        ...(r.asset || r.article ? [{ label: "残るもの", lines: ["元の素材・記事は消えません"] }] : []),
      ],
      note: "「元に戻す」はありません。次にサイトが作り直されたときに、公開サイトからも消えます。",
      href: hrefOf(r.id),
      state: stateOf(r),
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    await withSession(ctx.user, async (tx) => {
      const r = await find(tx, ctx, i.id, true);
      if (JSON.stringify(stateOf(r)) !== JSON.stringify(draft.state)) throw new CardStale();
      await tx.anniversary.delete({ where: { id: r.id } });
      await tx.auditLog.create({ data: { actorId: ctx.user.id, action: "anniversary.delete", targetType: "Anniversary", targetId: r.id, metadata: { date: r.date, title: r.title, via: "fitan" } } });
    });
    return { title: "記念日を消しました", rows: draft.rows.filter((r) => r.strong), note: SITE_GONE, links: SITE_LINK, href: "/anniversaries" };
  },
});
