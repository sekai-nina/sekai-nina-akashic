import * as z from "zod";
import { intentsOf } from "@/lib/fitan/intents";
import type { Prisma } from "@prisma/client";
import { prisma, withSession, type TransactionClient } from "@/lib/db";
import { DISCOVERY_CONFIDENCES, FOOD_CATEGORIES, type FoodCategoryValue } from "@/lib/discoveries/core";
import { AUTO_DRAFT_WINDOW_DAYS, listDiscoveries, type DiscoveryView } from "@/lib/domain/discoveries";
import {
  FoodNameSchema, listFoods, listGivenUpBlogs, listRejectedBlogs, rejectBlog, renameFood, restoreRejectedBlog, retryGivenUpBlog, reviewQueue, SaveBlogSchema, saveReviewedBlog,
  discoveryBlogWhere, setFoodCategory, type DiscoveryInput,
} from "@/lib/domain/discovery-review";
import { DISCOVERY_CONFIDENCE_LABELS, FOOD_CATEGORY_LABELS, normalizeText } from "@/lib/utils";
import { assertNoCopy } from "./copy";
import { assertSeen, CardStale, defineOp, ID, OpError, type CardDraft, type CardResult, type CardRow, type OpContext } from "./define";
import { noteAsset } from "./read";
import { SITE_GONE, SITE_LINK, SITE_NOTE } from "./site";
import { WRITERS } from "./write";

/**
 * 今日の発見の確定・棄却と、食べ物の名前・分類 (docs/fitan-pane-design.md の 15)。
 * 確定は「人が確かめた」印で、次の組み直しでサイトに出る。だから AI は決めず、中身を全部カードに出して人が押す。
 */
const hrefOf = (assetId: string) => `/discoveries?tab=review&asset=${assetId}`;
const BLOGS_SHOWN = 15;
const FOODS_SHOWN = 40;
/** 確かめて押すカードなので、ふつうは全文を出す */
const EXCERPT_SHOWN = 2_000;

const comboOf = (d: Pick<DiscoveryInput, "isFood" | "ingredients" | "result">) =>
  d.isFood ? `${d.ingredients.join(" ＋ ") || "（材料なし）"}${d.result ? ` → ${d.result}` : ""}` : "食べ物以外の発見";
const cut = (s: string) => (s.length > EXCERPT_SHOWN ? `${s.slice(0, EXCERPT_SHOWN)}…（あと ${s.length - EXCERPT_SHOWN} 字）` : s);

const inputOf = (d: DiscoveryInput): DiscoveryInput => ({ heading: d.heading, excerpt: d.excerpt, isFood: d.isFood, ingredients: d.ingredients, result: d.result, confidence: d.confidence });

const ROW = { heading: true, excerpt: true, isFood: true, ingredients: true, result: true, confidence: true, reviewedAt: true, rejectedAt: true } satisfies Prisma.DiscoverySelect;

/** ブログの発見の今の中身 (棄却したものも)。カードを出したときと比べるのにも使う */
async function rowsOf(tx: TransactionClient, assetId: string) {
  return tx.discovery.findMany({ where: { assetId }, orderBy: { position: "asc" }, select: ROW });
}
type Row = Awaited<ReturnType<typeof rowsOf>>[number];

/** 「今日の発見」のブログと、bot が抜き出したその欄の文。見えない・今日の発見のブログでなければ null */
async function blogOf(tx: TransactionClient, assetId: string) {
  const a = await tx.asset.findFirst({ where: { id: assetId, ...discoveryBlogWhere }, select: { id: true, title: true, kind: true, canonicalDate: true, texts: { where: { textType: "extracted" }, select: { content: true }, take: 1 } } });
  return a && { ...a, source: a.texts[0]?.content ?? "" };
}
/** AI に渡す元の文の長さ。これより後ろは、画面で直す */
const SOURCE_SHOWN = 3_000;
const bare = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
/** 抜粋はサイトに「本人の文」として出る。元のブログに無い文は入れさせない */
function assertExcerpts(source: string, excerpts: readonly (string | undefined)[]) {
  const wrong = excerpts.find((e) => e !== undefined && !bare(source).includes(bare(e)));
  if (wrong) throw new OpError(`この抜粋は、元のブログの「今日の発見」の文にありません: ${wrong.slice(0, 40)}。list_discoveries の source の文を、そのまま使ってください`);
}
const stateOf = (rows: readonly Row[]) => ({
  rows: rows.map((r) => ({ ...inputOf(r), reviewedAt: r.reviewedAt?.toISOString() ?? null, rejectedAt: r.rejectedAt?.toISOString() ?? null })),
});

const forAi = (rows: readonly (DiscoveryInput & { no?: number; reviewed?: boolean })[], full: boolean) =>
  rows.map((d, i) => ({
    index: i + 1,
    ...(d.no ? { no: d.no } : {}),
    heading: d.heading,
    ...(d.isFood ? { ingredients: d.ingredients, result: d.result } : { isFood: false }),
    confidence: d.confidence,
    ...(full ? { excerpt: d.excerpt.slice(0, 1_000) } : {}),
  }));

export const listDiscoveriesOp = defineOp({
  name: "discovery.list",
  tool: "list_discoveries",
  label: "今日の発見を見る",
  risk: "read",
  roles: WRITERS,
  notWhileWriting: true,
  step: "今日の発見を見ています",
  description:
    "ブログの「今日の発見」を、ブログごとに返す。status は waiting=確認待ち・confirmed=確定済み (サイトに出る)・rejected=棄却済み・all。q は見出し・食べ物の名前の一部。" +
    "assetId (ブログ) を渡すと、その 1 本の中身を抜粋まで、元のブログの文 (source) と一緒に返す。foods: true なら、食べ物の名前と分類・使われた回数を返す。確定・直し・棄却の前に、これで中身を確かめる。",
  input: z.object({
    status: z.enum(["waiting", "confirmed", "rejected", "all"]).default("waiting"),
    q: z.string().trim().max(60).default(""),
    assetId: ID.optional(),
    foods: z.boolean().default(false),
  }),
  async run({ user, seen }, i) {
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const matches = (s: string) => words.every((w) => normalizeText(s).includes(w));
    if (i.assetId) {
      const { asset, rows } = await withSession(user, async (tx) => ({ asset: await blogOf(tx, i.assetId!), rows: await rowsOf(tx, i.assetId!) }));
      if (!asset) throw new OpError("そのブログに、今日の発見はありません");
      noteAsset(seen, asset);
      return { assetId: asset.id, blog: asset.title, status: statusOf(rows), discoveries: forAi(rows, true), source: asset.source.slice(0, SOURCE_SHOWN), ...(asset.source.length > SOURCE_SHOWN ? { sourceIsCut: true } : {}) };
    }
    if (!i.foods && i.status === "rejected") {
      const blogs = (await listRejectedBlogs(user.clearance)).filter((b) => matches(`${b.title} ${b.headings.join(" ")}`));
      await noteBlogs(user, seen, blogs.slice(0, BLOGS_SHOWN).map((b) => b.assetId));
      return { total: blogs.length, blogs: blogs.slice(0, BLOGS_SHOWN) };
    }
    const all = await listDiscoveries(user.clearance);
    if (i.foods) {
      const foods = (await listFoods(all)).filter((f) => matches(f.name));
      return { total: foods.length, foods: foods.slice(0, FOODS_SHOWN).map((f) => ({ name: f.name, category: f.category ? FOOD_CATEGORY_LABELS[f.category] : "まだ", used: f.asIngredient + f.asResult })) };
    }
    const blogs = new Map<string, DiscoveryView[]>();
    for (const d of all) blogs.set(d.assetId, [...(blogs.get(d.assetId) ?? []), d]);
    const waiting = new Set(reviewQueue(all));
    const hit = [...blogs].filter(([id, ds]) => (i.status === "all" || waiting.has(id) === (i.status === "waiting")) && ds.some((d) => matches(`${d.heading} ${d.ingredients.join(" ")} ${d.result ?? ""} ${d.blogTitle}`)));
    // 確認待ちは画面と同じ古い順、ほかは新しい順
    if (i.status !== "waiting") hit.reverse();
    const shown = hit.slice(0, BLOGS_SHOWN);
    const givenUp = i.status === "waiting" ? await listGivenUpBlogs(user.clearance) : [];
    await noteBlogs(user, seen, [...shown.map(([id]) => id), ...givenUp.slice(0, BLOGS_SHOWN).map((b) => b.assetId)]);
    return {
      total: hit.length,
      waitingBlogs: waiting.size,
      ...(givenUp.length ? { draftFailed: { note: "自動の下書きに失敗したブログ。prepare_discovery_retry でやり直せる", total: givenUp.length, blogs: givenUp.slice(0, BLOGS_SHOWN).map((b) => ({ assetId: b.assetId, blog: b.title })) } } : {}),
      blogs: shown.map(([id, ds]) => ({ assetId: id, blog: ds[0].blogTitle, date: ds[0].date, status: waiting.has(id) ? "確認待ち" : "確定済み", discoveries: forAi(ds, false) })),
    };
  },
});

const statusOf = (rows: readonly Row[]) => (!rows.length ? "まだ発見が無い" : rows.some((r) => r.rejectedAt) ? "棄却済み" : rows.every((r) => r.reviewedAt) ? "確定済み" : "確認待ち");

async function noteBlogs(user: OpContext["user"], seen: OpContext["seen"], ids: string[]) {
  if (!ids.length) return;
  const rows = await withSession(user, (tx) => tx.asset.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, kind: true, canonicalDate: true } }));
  for (const a of rows) noteAsset(seen, a);
}

const CHANGE = z.object({
  index: z.number().int().min(1).max(10).describe("list_discoveries の index"),
  heading: z.string().trim().min(1).max(200).optional(),
  excerpt: z.string().trim().min(1).max(5_000).optional().describe("本文の抜粋。source の文をそのまま"),
  isFood: z.boolean().optional(),
  ingredients: z.array(z.string().trim().min(1).max(50)).max(20).optional().describe("直したあとの材料の全部"),
  result: z.string().trim().max(50).optional().describe("できあがる味。空なら消す"),
  confidence: z.enum(DISCOVERY_CONFIDENCES).optional().describe("certain=言い切り・maybe=かも・hearsay=らしい"),
  remove: z.boolean().optional().describe("この発見だけを消す"),
});
const ADD = z.object({
  heading: z.string().trim().min(1).max(200),
  excerpt: z.string().trim().min(1).max(5_000).describe("本文の抜粋。source の文をそのまま"),
  isFood: z.boolean(),
  ingredients: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  result: z.string().trim().max(50).default(""),
  confidence: z.enum(DISCOVERY_CONFIDENCES).default("certain"),
});
const REVIEW_INPUT = z.object({
  assetId: ID,
  action: z.enum(["confirm", "reject", "restore"]).describe("confirm=確定する (直すときも)・reject=載せる発見なしで棄却する・restore=棄却を取り消す"),
  changes: z.array(CHANGE).max(10).default([]).describe("confirm のときだけ。頼まれた所だけ"),
  adds: z.array(ADD).max(5).default([]).describe("confirm のときだけ。足すよう頼まれた発見"),
});
type ReviewInput = z.output<typeof REVIEW_INPUT>;

function applyChanges(rows: readonly Row[], { changes, adds }: Pick<ReviewInput, "changes" | "adds">): DiscoveryInput[] {
  const bad = changes.find((c) => c.index > rows.length);
  if (bad) throw new OpError(`${bad.index} 番目の発見はありません (${rows.length} 件)`);
  const next = rows.flatMap((r, n) => {
    const mine = changes.filter((c) => c.index === n + 1);
    if (mine.some((c) => c.remove)) return [];
    return [mine.reduce<DiscoveryInput>((d, { index: _i, remove: _r, ...c }) => ({ ...d, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) }), inputOf(r))];
  });
  next.push(...adds.map((a) => ({ ...a, result: a.result || null })));
  if (!next.length) throw new OpError("発見が 1 件も残りません。載せる発見が無いブログなら、reject を使ってください");
  const parsed = SaveBlogSchema.safeParse(next);
  if (!parsed.success) throw new OpError(parsed.error.issues[0].message);
  return parsed.data.map((d) => ({ ...d, ingredients: d.isFood ? [...new Set(d.ingredients)] : [], result: (d.isFood && d.result) || null }));
}

/** 1 件を、カードの行にする。直す所は「今 → あと」で出す */
function discoveryRows(label: string, now: DiscoveryInput | null, next: DiscoveryInput | null): CardRow[] {
  if (!next) return now ? [{ label: `${label}（消す）`, lines: [now.heading, comboOf(now)], warn: true }] : [];
  const edits = !now ? [] : [
    ...(now.heading !== next.heading ? [`見出し: ${now.heading} → ${next.heading}`] : []),
    ...(comboOf(now) !== comboOf(next) ? [`今の組み合わせ: ${comboOf(now)}`, `あとの組み合わせ: ${comboOf(next)}`] : []),
    ...(now.confidence !== next.confidence ? [`確信度: ${DISCOVERY_CONFIDENCE_LABELS[now.confidence]} → ${DISCOVERY_CONFIDENCE_LABELS[next.confidence]}`] : []),
    ...(now.excerpt !== next.excerpt ? ["本文の抜粋（下の 2 つ）"] : []),
  ];
  return [
    { label, lines: [next.heading, comboOf(next), `確信度: ${DISCOVERY_CONFIDENCE_LABELS[next.confidence]}`], strong: true },
    ...(edits.length ? [{ label: "直した所", lines: edits }] : []),
    ...(now && now.excerpt !== next.excerpt ? [{ label: "今の抜粋", lines: [cut(now.excerpt)] }] : []),
    { label: now && now.excerpt !== next.excerpt ? "直した抜粋" : "本文の抜粋", lines: [cut(next.excerpt)] },
  ];
}

/** カードを出したときの中身のままか (ロックの中で見る) */
const unchanged = (assetId: string, draft: CardDraft) => async (tx: TransactionClient) => {
  if (JSON.stringify(stateOf(await rowsOf(tx, assetId))) !== JSON.stringify(draft.state)) throw new CardStale();
};

export const reviewDiscoveryOp = defineOp({
  name: "discovery.review",
  tool: "prepare_discovery_review",
  label: "今日の発見を確定・棄却する",
  risk: "confirm",
  roles: WRITERS,
  intents: ["settle", "edit", "remove", "add"],
  about: "discovery",
  notWhileWriting: true,
  step: "今日の発見を確かめています",
  description:
    "ブログ 1 本の今日の発見を、確定する・直して確定する・抜けている発見を足して確定する (adds)・棄却する・棄却を取り消す確認カードを出す。直すのは頼まれた所だけで、下書きが正しいかを自分で決めて直さない。" +
    "先に list_discoveries に assetId を渡して中身を読む。1 回に 1 本。",
  input: REVIEW_INPUT,
  async resolve(ctx, i) {
    const t = ctx.said.normalize("NFKC");
    const asked = intentsOf(ctx.said);
    if (i.changes.length && !asked.has("edit") && !asked.has("remove") && !asked.has("unify") && !/で確定|[つ番]目/.test(t)) {
      throw new OpError("直すことは頼まれていません。changes なしで出してください。直したほうがよい所があれば、返事に書いてください");
    }
    if (i.adds.length && !asked.has("add") && !/抜け|漏れ|もう\s*[1一]\s*(?:件|つ)/.test(t)) throw new OpError("発見を足すことは頼まれていません。抜けている発見があれば、返事に書いてください");
    if (i.action !== "confirm" && (i.adds.length || i.changes.length)) throw new OpError("changes と adds は confirm のときだけ使えます");
    if (i.action === "reject" && !/棄却|見送|発見(?:は|が)?(?:なし|無し|無い|ない)|載せない|出さない/.test(t)) throw new OpError("棄却は頼まれていません。1 件だけ消すなら confirm の changes に remove を使ってください");
    if (i.action === "restore" && !/棄却|見送|確認待ちに/.test(t)) throw new OpError("棄却の取り消しは頼まれていません");
    await assertNoCopy(ctx, "今日の発見", [...i.changes, ...i.adds].flatMap((c) => c.heading ?? []).join("\n") || undefined);
    return i;
  },
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "assets", [i.assetId]);
    const { asset, rows } = await withSession(ctx.user, async (tx) => ({ asset: await blogOf(tx, i.assetId), rows: await rowsOf(tx, i.assetId) }));
    if (!asset || (!rows.length && !i.adds.length)) throw new OpError("そのブログに、今日の発見はありません");
    const status = statusOf(rows);
    const head: CardRow[] = [{ label: "ブログ", lines: [asset.title], strong: true }, { label: "今", lines: [status] }];
    const base = { href: hrefOf(i.assetId), state: stateOf(rows) };
    const name = (n: number) => (rows.length + i.adds.length > 1 ? `発見 ${n + 1}` : "発見");
    if (i.action !== "confirm") {
      const restore = i.action === "restore";
      if (restore !== (status === "棄却済み")) throw new OpError(restore ? "このブログは棄却されていません" : "もう棄却してあります");
      return {
        ...base,
        title: restore ? "棄却を取り消しますか？" : "このブログの発見を棄却しますか？",
        button: restore ? "棄却を取り消す" : "棄却する",
        rows: [...head, ...rows.map((r, n) => ({ label: name(n), lines: [r.heading, comboOf(r)] }))],
        note: restore
          ? rows.every((r) => r.reviewedAt) ? "確定済みに戻り、次にサイトが作り直されたときに出ます。" : "確認待ちに戻ります。サイトには、確定するまで出ません。"
          : `サイトに出なくなります。${status === "確定済み" ? "いま出ているものも、次にサイトが作り直されたときに消えます。" : ""}行は残るので「棄却を取り消して」で戻せます。`,
      };
    }
    if (status === "棄却済み") throw new OpError("棄却してあるブログです。先に「棄却を取り消して」と頼んでもらってください");
    assertExcerpts(asset.source, [...i.changes, ...i.adds].map((c) => c.excerpt));
    const next = applyChanges(rows, i);
    if (status === "確定済み" && JSON.stringify(next) === JSON.stringify(rows.map(inputOf))) throw new OpError("もう、そのとおりに確定してあります");
    const removed = new Set(i.changes.filter((c) => c.remove).map((c) => c.index));
    let k = 0;
    return {
      ...base,
      title: i.changes.length || i.adds.length ? "直して確定しますか？" : "この今日の発見を確定しますか？",
      button: "確かめたので、確定する",
      rows: [...head, ...rows.flatMap((r, n) => discoveryRows(name(n), r, removed.has(n + 1) ? null : next[k++])), ...i.adds.flatMap((_, n) => discoveryRows(`${name(rows.length + n)}（足す）`, null, next[k++]))],
      note: "確定は、人が確かめたという印です。次にサイトが作り直されたときに「今日の発見ノート」に出ます。押したあとの直しは、もう一度頼むか画面で。",
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const check = unchanged(i.assetId, draft);
    const wasLive = (draft.state as ReturnType<typeof stateOf>).rows.some((r) => r.reviewedAt);
    if (i.action === "confirm") {
      const rows = await withSession(ctx.user, (tx) => rowsOf(tx, i.assetId));
      await saveReviewedBlog(ctx.user.clearance, i.assetId, applyChanges(rows, i), new Date(), check);
    } else if (i.action === "reject") await rejectBlog(ctx.user.clearance, i.assetId, new Date(), check);
    else await restoreRejectedBlog(ctx.user.clearance, i.assetId, check);
    await auditDiscovery(ctx, `discovery.${i.action}`, i.assetId, { changes: i.changes.length, adds: i.adds.length });
    const title = { confirm: "今日の発見を確定しました", reject: "このブログの発見を棄却しました", restore: "棄却を取り消しました" }[i.action];
    return { title, rows: draft.rows.slice(0, 1), ...(i.action === "confirm" ? { note: SITE_NOTE, links: SITE_LINK } : i.action === "reject" && wasLive ? { note: SITE_GONE, links: SITE_LINK } : {}), href: draft.href };
  },
});

async function auditDiscovery(ctx: OpContext, action: string, targetId: string, metadata: object) {
  await withSession(ctx.user, (tx) => tx.auditLog.create({ data: { actorId: ctx.user.id, action, targetType: "Discovery", targetId, metadata: { ...metadata, via: "fitan" } } }));
}

/** `DISCOVERY_AI_MODEL` の見込み (20 本で $0.1 ほど) から。試すのは 3 回まで */
const RETRY_COST = "1 回 $0.01 ほど。だめなら 3 回まで試すので、最大 $0.03 ほど";

export const retryDiscoveryOp = defineOp({
  name: "discovery.retry",
  tool: "prepare_discovery_retry",
  label: "今日の発見の下書きをやり直す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["retry"],
  about: "discovery",
  area: "discovery",
  step: "下書きに失敗したブログを確かめています",
  description: "自動の下書きに失敗したブログを、もう一度下書きさせる確認カードを出す。Claude の費用がかかる。1 回に 1 本。先に list_discoveries の draftFailed で assetId を確かめる。",
  input: z.object({ assetId: ID }),
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "assets", [i.assetId]);
    const blog = (await listGivenUpBlogs(ctx.user.clearance)).find((b) => b.assetId === i.assetId);
    if (!blog) throw new OpError("そのブログは、下書きに失敗したものではありません");
    if (!blog.inWindow) throw new OpError(`登録から ${AUTO_DRAFT_WINDOW_DAYS} 日を過ぎたブログは、自動では下書きされません。今日の発見の画面で手で書くか、抜けている発見として足せます`);
    return {
      title: "このブログの下書きをやり直しますか？",
      button: "やり直す",
      rows: [{ label: "ブログ", lines: [blog.title], strong: true }, { label: "これまで", lines: [`${blog.attempts} 回試して、できませんでした`] }, { label: "費用の目安", lines: [RETRY_COST] }],
      note: "15 分ごとの自動の処理が、次の回に下書きします。できた下書きは確認待ちに並び、確定するまでサイトには出ません。",
      href: "/discoveries",
      state: { attempts: blog.attempts },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    await retryGivenUpBlog(ctx.user.clearance, i.assetId);
    await auditDiscovery(ctx, "discovery.retry", i.assetId, {});
    return { title: "下書きのやり直しを頼みました", rows: draft.rows.slice(0, 1), note: "15 分ほどで確認待ちに並びます。", href: "/discoveries" };
  },
});

const FOOD_INPUT = z
  .object({
    name: FoodNameSchema.describe("今の名前"),
    newName: FoodNameSchema.optional().describe("頼んだ人が言った新しい名前。もうある名前なら統合になる"),
    category: z.enum(FOOD_CATEGORIES).optional().describe("fruit=果物・vegetable=野菜・sweet=甘いもの・dish=主食・おかず・dairy=乳製品・seasoning=調味料・drink=飲み物"),
  })
  .refine((i) => i.newName || i.category, "newName か category を渡してください");

export const changeFoodOp = defineOp({
  name: "discovery.changeFood",
  tool: "prepare_food_change",
  label: "今日の発見の食べ物の名前・分類を変える",
  risk: "confirm",
  roles: WRITERS,
  intents: ["unify", "edit"],
  about: "discovery",
  notWhileWriting: true,
  step: "食べ物の名前を確かめています",
  description: "今日の発見に出てくる食べ物の名前を変える・ほかの名前にまとめる・分類を変える確認カードを出す。全部の発見で変わる。1 本のブログの材料だけを直すなら prepare_discovery_review。",
  input: FOOD_INPUT,
  async resolve(ctx, i) {
    if (i.newName && !normalizeText(ctx.said).includes(normalizeText(i.newName))) throw new OpError("その新しい名前は、頼んだ人の文にありません");
    return i;
  },
  async prepare(ctx, i): Promise<CardDraft> {
    const foods = await listFoods(await listDiscoveries(ctx.user.clearance));
    const now = foods.find((f) => f.name === i.name);
    if (!now) throw new OpError(`「${i.name}」という食べ物はありません。list_discoveries の foods で確かめてください`);
    const rename = i.newName && i.newName !== i.name ? i.newName : null;
    const into = rename ? foods.find((f) => f.name === rename) : undefined;
    // 発見から名前が消えても、分類の行は残る。残っていれば、名前を変えたあとの分類はそちらになる (`renameFood`)
    const kept = rename ? await prisma.discoveryFood.findUnique({ where: { name: rename }, select: { category: true } }) : null;
    const current = kept ? (kept.category as FoodCategoryValue) : now.category;
    const category = i.category ?? current;
    const labelOf = (c: FoodCategoryValue | null) => (c ? FOOD_CATEGORY_LABELS[c] : "まだ");
    if (!rename && current === category) throw new OpError("もう、そのとおりになっています");
    const used = now.asIngredient + now.asResult;
    return {
      title: into ? "2 つの食べ物の名前をまとめますか？" : rename ? "食べ物の名前を変えますか？" : "食べ物の分類を変えますか？",
      button: into ? "まとめる" : "変える",
      rows: [
        { label: "名前", lines: [rename ? `${i.name} → ${rename}` : i.name], strong: true },
        { label: "分類", lines: [now.category === category ? labelOf(category) : `${labelOf(now.category)} → ${labelOf(category)}`] },
        ...(rename ? [{ label: "書き換わるもの", lines: [`この名前を使っている発見（${used} か所）の材料・できあがる味`] }] : []),
        ...(into ? [{ label: "気をつけること", lines: [`「${rename}」はもうあります（${into.asIngredient + into.asResult} か所）。まとめたあとは、2 つに分け直せません`], warn: true }] : []),
      ],
      note: `次にサイトが作り直されたときに、公開サイトにも出ます。${into ? "「元に戻す」はありません。" : "戻すときは、もう一度頼んでください。"}`,
      href: "/discoveries?tab=foods",
      state: { used, into: into ? into.asIngredient + into.asResult : null, category: current },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const name = i.newName ?? i.name;
    // 押された時点でカードを作り直して比べてあるので、ここでは画面の操作と同じ書き込みをする
    if (name !== i.name) await renameFood(ctx.user.clearance, i.name, name);
    if (i.category) await setFoodCategory(name, i.category);
    await prisma.auditLog.create({ data: { actorId: ctx.user.id, action: "discovery.food", targetType: "DiscoveryFood", targetId: i.name, metadata: { to: name, category: i.category ?? null, via: "fitan" } } });
    return { title: "食べ物を直しました", rows: draft.rows.slice(0, 2), note: SITE_NOTE, links: SITE_LINK, href: draft.href };
  },
});
