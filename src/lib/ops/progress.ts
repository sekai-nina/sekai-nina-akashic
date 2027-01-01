import * as z from "zod";
import type { Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { findOwnBlog, findOwnBlogs, findQuoteArticle, listBlogQuoteProgress, setBlogQuoteExcluded, startBlogQuoteDossier, type BlogQuoteStatus } from "@/lib/domain/blog-quotes";
import { listProgressEntries } from "@/lib/domain/look-back-progress";
import { MaterialProgressInputError, MaterialProgressPermissionError, setMaterialClipProgress } from "@/lib/domain/material-clip-progress";
import { addShowListRow, listShowProgress, planShowListRow, setShowProgress, type EpisodeStatus, type TargetStatus } from "@/lib/domain/show-progress";
import { isMaterialSourceKey } from "@/lib/clip-progress/material-items";
import { DEFAULT_FILTER, listHref, MATERIAL_VIEWPOINT, MENTION_BLOGS } from "@/lib/look-back/blogs";
import { MORE_KINDS, moreKind, moreListHref } from "@/lib/look-back/more";
import { VIDEO_ROWS } from "@/lib/look-back/progress";
import { groupHref } from "@/lib/watch/video";
import type { WatchGroupKey } from "@/lib/watch/groups";
import { SHOWS } from "@/lib/progress/shows";
import { normalizeText } from "@/lib/utils";
import { assertNotEditing } from "./article";
import { assertNoCopy } from "./copy";
import { assertSeen, canonical, defineOp, ID, OpError, titleLines, type CardDraft, type CardResult, type OpContext, type Seen } from "./define";
import { asked, dropFreshContainer } from "./events";
import { noteAsset } from "./read";
import { audit, WRITERS } from "./write";

/**
 * 記事化の進捗 (docs/fitan-pane-design.md の 16)。
 *
 * 「済」は、人が「もう書くことが無い」と決めた印。頼んだ人が言ったものだけに付ける (AI が素材を読んで決めない)
 */
const SHOW_KEYS = ["hinaai", "madamada", "hinanari"] as const;
const CLIPS = "clips:";
/** クリップし切ったか。「見返す」の「どこまで済んだか」と同じ種類・同じ数え方 */
const CLIP_KINDS: Record<string, string> = Object.fromEntries([
  { key: "blog", name: "坂井新奈のブログ" }, { key: "mention", name: "新奈の話が出るブログ" }, { key: "talk", name: "トーク" }, // 収集元から数えていた種類だけ (外番組・インスタライブ・Blu-ray・ライブの印は画面で付ける)
  ...VIDEO_ROWS.filter((v) => !["tv", "insta", "bluray"].includes(v.key)), ...MORE_KINDS,
].map((k) => [k.key, k.name]));
const WHAT = z.enum(["quotes", ...SHOW_KEYS, ...Object.keys(CLIP_KINDS).map((k) => `${CLIPS}${k}` as const)]);
type What = z.output<typeof WHAT>;
type ShowWhat = (typeof SHOW_KEYS)[number];
const isShow = (w: What): w is ShowWhat => (SHOW_KEYS as readonly string[]).includes(w);
const kindOf = (w: What) => (w.startsWith(CLIPS) ? w.slice(CLIPS.length) : null);
/** クリップの印の置き場所。同じ種類でも、動画によって収集元が違うので、番号に入れて渡す */
const clipKey = (m: { sourceKey: string; itemKey: string }) => `${m.sourceKey}|${m.itemKey}`;
function clipPlace(key: string): { dataSourceKey: string; itemKey: string } {
  const at = key.indexOf("|");
  const dataSourceKey = key.slice(0, at);
  if (at < 0 || !isMaterialSourceKey(dataSourceKey)) throw new OpError("read_progress の key を使ってください");
  return { dataSourceKey, itemKey: key.slice(at + 1) };
}
const clipsPath = (kind: string) =>
  kind === "blog" ? listHref(DEFAULT_FILTER) : kind === "mention" ? listHref({ ...DEFAULT_FILTER, who: MENTION_BLOGS }) : kind === "talk" ? "/look-back/talk" : moreKind(kind) ? moreListHref(moreKind(kind)!.key) : groupHref(kind as WatchGroupKey);
const whatLabel = (w: What) => (w === "quotes" ? "言葉記事" : isShow(w) ? SHOWS[w].label : `${CLIP_KINDS[kindOf(w)!]}のクリップ`);
const pathOf = (w: What) => (w === "quotes" ? "/progress/blog" : isShow(w) ? `/progress/${w}` : clipsPath(kindOf(w)!));

export const progressId = (what: string, key: string) => `${what}|${key}`;
const PAGE = 25;
const STATUS: Record<TargetStatus | EpisodeStatus | BlogQuoteStatus, string> = { todo: "まだ", partial: "途中", in_progress: "作業中", done: "済", excluded: "対象外" };

export const readProgressOp = defineOp({
  name: "progress.read",
  tool: "read_progress",
  label: "記事化の進み具合を見る",
  risk: "read",
  roles: WRITERS,
  area: "progress",
  step: (i) => `${whatLabel(i.what)}の進み具合を見ています`,
  description:
    "記事化の進み具合を返す。what: quotes=本人のブログごとの言葉記事 (名言)、hinaai / madamada / hinanari=番組の回ごとの「出演一覧の行」と「記事化」、clips:〇〇=その種類の素材をクリップし切ったか (「記事の素材」の観点。画面の「見返す」と同じ数。mention=ほかのメンバーのブログで新奈の話が出るもの)。" +
    "status: todo=まだ・partial=途中・in_progress=作業中・done=済・excluded=対象外。q は題名・日付・回番号の一部。25 件ずつで、page で続きを読む。返した key を set_progress に使う。",
  input: z.object({ what: WHAT, status: z.enum(["all", "todo", "partial", "in_progress", "done", "excluded"]).default("all"), q: z.string().trim().max(60).default(""), page: z.number().int().min(1).max(200).default(1) }),
  async run({ user, seen }, i) {
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const has = (s: string) => words.every((w) => normalizeText(s).includes(w));
    const page = <T extends { status: string }>(rows: T[], hit: (r: T) => boolean) => {
      const found = rows.filter((r) => (i.status === "all" || r.status === i.status) && hit(r));
      const counts = Object.fromEntries(Object.entries(Object.groupBy(rows, (r) => r.status)).map(([k, v]) => [STATUS[k as TargetStatus], v!.length]));
      return { counts, matched: found.length, page: i.page, shown: found.slice((i.page - 1) * PAGE, i.page * PAGE) };
    };
    if (isShow(i.what)) {
      const { shown, ...head } = page(await asked(() => listShowProgress(user, i.what as ShowWhat)), (r) => has(`#${r.episode} ${r.date} ${r.title} ${r.videos.map((v) => v.title).join(" ")}`));
      return {
        ...head,
        items: shown.map((r) => {
          seen.progress.set(progressId(i.what, String(r.episode)), { title: `#${r.episode}『${r.title}』` });
          for (const v of r.videos) noteAsset(seen, { id: v.assetId, title: v.title, kind: "video", canonicalDate: r.date ? new Date(`${r.date}T00:00:00+09:00`) : null });
          for (const a of r.articles.items) seen.articles.set(a.shortId, { title: a.title });
          return {
            key: String(r.episode), title: r.title, date: r.date, videos: r.videos.map((v) => ({ assetId: v.assetId, ...(v.extra ? { extra: v.subtitle } : {}) })),
            listRow: STATUS[r.listRow.status], articles: STATUS[r.articles.status], articleTitles: r.articles.items.slice(0, 5).map((a) => a.title), ...(r.listRow.note || r.articles.note ? { note: r.listRow.note || r.articles.note } : {}),
          };
        }),
      };
    }
    const kind = kindOf(i.what);
    if (kind) {
      const entries = (await listProgressEntries(user, kind, MATERIAL_VIEWPOINT)).map((e) => ({ ...e, status: e.done ? ("done" as const) : ("todo" as const) }));
      const { shown, ...head } = page(entries, (e) => has(`${e.title} ${e.date}`));
      return {
        ...head,
        items: shown.map((e) => {
          const key = clipKey(e);
          seen.progress.set(progressId(i.what, key), { title: e.title || e.date || e.itemKey });
          if (e.asset) noteAsset(seen, e.asset);
          return { key, title: e.title.slice(0, 60), date: e.date, done: e.done, clipped: e.clipped, ...(e.asset ? { assetId: e.asset.id } : {}) };
        }),
      };
    }
    const { shown, ...head } = page(await asked(() => listBlogQuoteProgress(user)), (r) => has(`${r.title} ${r.date}`));
    return {
      ...head,
      items: shown.map((r) => {
        seen.progress.set(progressId("quotes", r.assetId), { title: r.title });
        noteAsset(seen, { id: r.assetId, title: r.title, kind: "text", canonicalDate: r.date ? new Date(`${r.date}T00:00:00+09:00`) : null });
        if (r.article) seen.articles.set(r.article.shortId, { title: r.article.title });
        if (r.dossier) seen.dossiers.set(r.dossier.id, { title: `${r.title}の言葉記事` });
        return { key: r.assetId, title: r.title, date: r.date, status: STATUS[r.status], ...(r.article ? { article: r.article.shortId, quotes: r.article.quoteCount } : {}), ...(r.dossier ? { dossierId: r.dossier.id } : {}), ...(r.note ? { note: r.note } : {}) };
      }),
    };
  },
});

async function material<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof MaterialProgressInputError || e instanceof MaterialProgressPermissionError) throw new OpError(e.message);
    throw e;
  }
}

// ---------- 印 ----------

const SET = z.object({
  what: WHAT,
  keys: z.array(z.string().min(1).max(600)).min(1).max(100).transform((k) => [...new Set(k)]).describe("read_progress の key"),
  target: z.enum(["listRow", "articles"]).optional().describe("番組のとき: listRow=出演一覧の行、articles=記事化"),
  status: z.enum(["done", "excluded", "todo"]).describe("done=済、excluded=対象外、todo=印を外す"),
  note: z.string().trim().max(200).default("").describe("対象外にする理由など。頼んだ人が言ったときだけ"),
});
type Set_ = z.output<typeof SET>;

function check(ctx: OpContext, i: Set_) {
  assertSeen(ctx, "progress", i.keys.map((k) => progressId(i.what, k)));
  if (isShow(i.what)) {
    if (!i.target) throw new OpError("出演一覧の行のことか、記事化のことかを target に入れてください。分からなければ聞いてください");
    if (i.target === "listRow" && i.status === "done") throw new OpError("出演一覧の行は、記事に行を足すと済になります。行を足すなら prepare_list_row を使ってください");
  } else if (i.target) throw new OpError("target は番組のときだけ使えます");
  if (i.what === "quotes" && i.status === "done") throw new OpError("言葉記事は、記事ができると済になります。付けられるのは対象外だけです");
  if (kindOf(i.what) && (i.status === "excluded" || i.note)) throw new OpError("クリップの進み具合に付けられるのは「済」だけです (対象外・メモは付けられません)");
}

const targetKey = (i: Set_) => (i.target === "listRow" ? "list_row" : "articles");
const setLabel = (i: Set_) => `${whatLabel(i.what)}${isShow(i.what) ? `の「${i.target === "listRow" ? "出演一覧の行" : "記事化"}」` : ""}`;
const PROGRESS = { status: true, note: true, classification: true, updatedById: true } satisfies Prisma.ArticleProgressSelect;
const MATERIAL = { done: true, included: true, classification: true, updatedById: true } satisfies Prisma.MaterialClipStatusSelect;

/** 印の行の在りか。戻すときに、変えた後のままかを確かめて前の行に戻す */
const Row = z.object({ table: z.enum(["article", "clip"]), where: z.record(z.string(), z.string()), before: z.record(z.string(), z.unknown()).nullable(), after: z.record(z.string(), z.unknown()).nullable() });
type Where = Pick<z.output<typeof Row>, "table" | "where">;

async function wheresOf(ctx: OpContext, i: Set_): Promise<Where[]> {
  if (kindOf(i.what)) return i.keys.map((k) => ({ table: "clip", where: clipPlace(k) }));
  if (isShow(i.what)) return i.keys.map((materialKey) => ({ table: "article", where: { materialKind: i.what, materialKey, target: targetKey(i) } }));
  const blogs = await findOwnBlogs(ctx.user, i.keys);
  return i.keys.map((k) => {
    const blog = blogs.get(k);
    if (!blog) throw new OpError("本人のブログではないものがあります。read_progress の key を使ってください");
    return { table: "article", where: { materialKind: "blog", materialKey: blog.url, target: "quote_article" } };
  });
}

/** 印の行をまとめて読む。並びは `wheres` のとおりで、無ければ null */
async function readRows(tx: TransactionClient, wheres: readonly Where[]): Promise<(object | null)[]> {
  const pick = (table: Where["table"]) => wheres.filter((w) => w.table === table).map((w) => w.where);
  const [clip, article] = [pick("clip"), pick("article")];
  const found = new Map<string, object>();
  const put = (where: Record<string, string>, row: object) => found.set(canonical(where), row);
  if (clip.length) for (const { dataSourceKey, itemKey, ...row } of await tx.materialClipStatus.findMany({ where: { OR: clip }, select: { ...MATERIAL, dataSourceKey: true, itemKey: true } })) put({ dataSourceKey, itemKey }, row);
  if (article.length) for (const { materialKind, materialKey, target, ...row } of await tx.articleProgress.findMany({ where: { OR: article as Prisma.ArticleProgressWhereInput[] }, select: { ...PROGRESS, materialKind: true, materialKey: true, target: true } })) put({ materialKind, materialKey, target }, row);
  return wheres.map((w) => found.get(canonical(w.where)) ?? null);
}

export const setProgressOp = defineOp({
  name: "progress.set",
  tool: "set_progress",
  label: "進み具合の印を付ける",
  risk: "undoable",
  roles: WRITERS,
  intents: ["mark", "edit", "remove"],
  about: "progress",
  area: "progress",
  step: "進み具合の印を付けています",
  description: "記事化の進み具合に「済」「対象外」の印を付ける・外す。先に read_progress で key を確かめる。済かどうかを自分で決めない。頼んだ人が言ったものだけ。",
  input: SET,
  count: (i) => i.keys.length,
  async bulk(ctx, i): Promise<CardDraft> {
    check(ctx, i);
    const names = i.keys.map((k) => (isShow(i.what) ? `#${k}` : (ctx.seen.progress.get(progressId(i.what, k))?.title ?? k)));
    return {
      title: `${i.keys.length} 件の進み具合を変えますか？`,
      button: `${i.keys.length} 件変える`,
      rows: [{ label: "何の", lines: [setLabel(i)] }, { label: "印", lines: [i.status === "todo" ? "印を外す" : STATUS[i.status]], strong: true }, { label: "件数", lines: [`${i.keys.length} 件`] }, ...(isShow(i.what) ? [{ label: "回", lines: titleLines(names, 30) }] : [])],
      note: "押したあとも「元に戻す」で戻せます。",
      href: pathOf(i.what),
      state: { keys: i.keys },
    };
  },
  async run(ctx, i) {
    check(ctx, i);
    const wheres = await wheresOf(ctx, i);
    const read = () => withSession(ctx.user, (tx) => readRows(tx, wheres));
    const before = await read();
    const failed: string[] = [];
    // 1 件ずつ、画面と同じ検査 (その回の動画があるか・機密) を通して書く。多いときも 4 件ずつ
    for (let n = 0; n < i.keys.length; n += 4) {
      const part = i.keys.slice(n, n + 4);
      const done = await Promise.allSettled(part.map((k) => setOne(ctx, i, k)));
      done.forEach((r, m) => {
        if (r.status === "fulfilled") return;
        if (!(r.reason instanceof OpError)) console.error("[fitan] 進み具合の印を付けられませんでした", r.reason);
        failed.push(`${ctx.seen.progress.get(progressId(i.what, part[m]))?.title ?? part[m]}${r.reason instanceof OpError ? `（${r.reason.message}）` : ""}`);
      });
    }
    const after = await read();
    const rows = wheres.map((w, n) => ({ ...w, before: before[n], after: after[n] })).filter((r) => canonical(r.before) !== canonical(r.after));
    if (!rows.length) {
      if (failed.length) throw new OpError(`印を付けられませんでした: ${titleLines(failed, 5).join("、")}`);
      return { ok: true, note: "もうその印なので、何も変えていない" };
    }
    const names = i.keys.map((k) => ctx.seen.progress.get(progressId(i.what, k))?.title ?? k);
    const text = i.status === "todo" ? "の印を外しました" : `を「${STATUS[i.status]}」にしました`;
    return withSession(ctx.user, async (tx) => {
      await ctx.record(tx, {
        summary: `${setLabel(i)}: ${names.length === 1 ? names[0] : `${rows.length} 件`}${text}${i.note ? `\n${i.note}` : ""}${failed.length ? `\nできなかったもの: ${titleLines(failed, 5).join("、")}` : ""}`,
        href: pathOf(i.what),
        count: rows.length,
        after: { rows },
      });
      return { ok: true, changed: rows.length, ...(failed.length ? { failed } : {}) };
    });
  },
  async undo(tx, _user, saved) {
    const { rows } = z.object({ rows: z.array(Row) }).parse(saved.after);
    const now = await readRows(tx, rows);
    if (rows.some((r, n) => canonical(now[n]) !== canonical(r.after))) throw new OpError("そのあとで印が変えられたものがあるので戻せません");
    for (const r of rows) {
      if (r.table === "clip") {
        await tx.materialClipStatus.deleteMany({ where: r.where });
        if (r.before) await tx.materialClipStatus.create({ data: { ...r.where, ...r.before } as Prisma.MaterialClipStatusUncheckedCreateInput });
      } else {
        await tx.articleProgress.deleteMany({ where: r.where as Prisma.ArticleProgressWhereInput });
        if (r.before) await tx.articleProgress.create({ data: { ...r.where, ...r.before } as Prisma.ArticleProgressUncheckedCreateInput });
      }
    }
  },
});

function setOne(ctx: OpContext, i: Set_, key: string): Promise<void> {
  if (kindOf(i.what)) {
    const { dataSourceKey, itemKey } = clipPlace(key);
    return material(() => setMaterialClipProgress(ctx.user, dataSourceKey, itemKey, i.status === "done"));
  }
  if (isShow(i.what)) return asked(() => setShowProgress(ctx.user, i.what as ShowWhat, Number(key), targetKey(i), i.status === "todo" ? null : i.status, i.note));
  return asked(() => setBlogQuoteExcluded(ctx.user, key, i.status === "excluded", i.note));
}

// ---------- 言葉記事を始める ----------

export const startQuoteOp = defineOp({
  name: "progress.quote",
  tool: "start_quote_article",
  label: "言葉記事の企画を作る",
  risk: "undoable",
  roles: WRITERS,
  intents: ["create", "add"],
  about: "progress",
  area: "progress",
  step: "言葉記事の企画を作っています",
  description: "本人のブログ 1 本の名言をまとめる「言葉記事」の企画を作り、そのブログを入れる。もう作業中の企画があれば、それを返す。名言を選んで本文にするのは、その企画の作業台でする。",
  input: z.object({ assetId: ID }),
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "assets", [i.assetId]);
    const b = await asked(() => findOwnBlog(ctx.user, i.assetId));
    return { title: "言葉記事の企画を作りますか？", button: "作る", rows: [{ label: "ブログ", lines: [b.title], strong: true }], note: "押したあとも「元に戻す」で戻せます。", href: "/progress/blog", state: { id: b.id } };
  },
  async run(ctx, i) {
    assertSeen(ctx, "assets", [i.assetId]);
    const blog = await asked(() => findOwnBlog(ctx.user, i.assetId));
    const article = await findQuoteArticle(ctx.user, blog);
    if (article) {
      ctx.seen.articles.set(article.shortId, { title: article.title });
      throw new OpError(`このブログの言葉記事は、もうあります: ${article.title} (shortId: ${article.shortId})`);
    }
    const had = await withSession(ctx.user, (tx) => tx.dossier.findMany({ where: { articleTemplate: "quote_blog", items: { some: { assetId: i.assetId } } }, select: { id: true } }));
    const id = await asked(() => startBlogQuoteDossier(ctx.user, i.assetId));
    return withSession(ctx.user, async (tx) => {
      const d = await tx.dossier.findUniqueOrThrow({ where: { id }, select: { title: true, summary: true, items: { select: { id: true } } } });
      ctx.seen.dossiers.set(id, { title: d.title });
      if (had.some((x) => x.id === id)) return { ok: true, dossierId: id, note: "もう作業中の企画があったので、新しく作っていない" };
      await ctx.record(tx, { summary: `企画「${d.title}」を作りました`, href: `/studio/${id}`, count: 1, after: { dossierId: id, title: d.title, summary: d.summary, items: d.items.map((x) => x.id) } });
      await audit(tx, ctx, "dossier.create", "Dossier", id, { quoteBlog: blog.id });
      return { ok: true, dossierId: id, title: d.title };
    });
  },
  undo: (tx, _user, saved) => dropFreshContainer(tx, z.object({ dossierId: z.string(), title: z.string(), summary: z.string(), items: z.array(z.string()) }).parse(saved.after)),
});

// ---------- 出演一覧の行 ----------

const LIST_ROW = z.object({
  show: z.enum(SHOW_KEYS),
  assetId: ID.describe("その回の動画 (read_progress の videos)"),
  gendou: z.boolean().optional().describe("ひなあい・まだまだ: 坂井新奈の言動があったか (○ / —)。頼んだ人に聞く"),
  supplement: z.string().trim().max(300).optional().describe("ひなあい・まだまだの「補足」"),
  guest: z.string().trim().max(200).optional().describe("ひななりの「ゲスト」"),
  title: z.string().trim().max(200).optional().describe("題を直すときだけ"),
});

async function planRow(ctx: OpContext, i: z.output<typeof LIST_ROW>) {
  assertSeen(ctx, "assets", [i.assetId]);
  await assertNoCopy(ctx, "補足", i.supplement);
  const mark = SHOWS[i.show].listCells.some((c) => c.kind === "mark");
  if (mark && i.gendou === undefined) throw new OpError("坂井新奈の言動があったか (○ か —) を、頼んだ人に聞いてください");
  if (mark ? i.guest !== undefined : i.supplement !== undefined || i.gendou !== undefined) throw new OpError(`${SHOWS[i.show].label}の表に無い欄です。使えるのは ${SHOWS[i.show].listCells.map((c) => c.name).join("・")} です`);
  const cells: Record<string, string> = mark ? { 言動: i.gendou ? "○" : "—", 補足: i.supplement ?? "" } : { ゲスト: i.guest ?? "" };
  if (i.title) cells["タイトル"] = i.title;
  const plan = await asked(() => planShowListRow(ctx.user, i.show, i.assetId, cells));
  assertNotEditing(ctx, plan.target.shortId);
  return { cells, plan };
}

export const addListRowOp = defineOp({
  name: "progress.listRow",
  tool: "prepare_list_row",
  label: "出演一覧に行を足す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["add", "create"],
  about: "progress",
  area: "progress",
  step: "足す行を組んでいます",
  description: "ひなあい・まだまだ・ひななりの、年度別の出演一覧の記事に、その回の行を足す確認カードを出す。動画は記事の出典にもなる。先に read_progress で回を確かめる。サイトに出すには、足したあとで push が要る。",
  input: LIST_ROW,
  async prepare(ctx, i): Promise<CardDraft> {
    const { cells, plan } = await planRow(ctx, i);
    return {
      title: "出演一覧に、この行を足しますか？",
      button: "行を足す",
      rows: [
        { label: "記事", lines: [plan.target.title], strong: true },
        { label: "回", lines: [`#${plan.label}（${plan.date}）『${plan.title}』`] },
        ...Object.entries(cells).filter(([k]) => k !== "タイトル").map(([k, v]) => ({ label: k, lines: [v || "なし"] })),
        { label: "足す行", lines: [plan.line] },
      ],
      note: "「元に戻す」はできません (記事の編集画面で行を消せます)。サイトには、記事を push するまで出ません。",
      href: `/progress/${i.show}`,
      state: { shortId: plan.target.shortId, updatedAt: plan.target.updatedAt.toISOString() },
    };
  },
  async execute(ctx, i): Promise<CardResult> {
    const { cells } = await planRow(ctx, i);
    const r = await asked(() => addShowListRow(ctx.user, i.show, i.assetId, cells, false));
    return {
      title: `「${r.article.title}」に #${r.label} の行を足しました`,
      rows: [],
      links: [{ label: "記事を開く", href: `/articles/${r.article.shortId}` }],
      follow: { label: "この記事を push する", op: "article.push", input: { publish: [], update: [r.article.shortId] } },
      href: `/articles/${r.article.shortId}`,
    };
  },
});
