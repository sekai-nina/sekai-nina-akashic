/**
 * 「入れていない素材」のある企画 (記事が既にある企画に、まだ記事に載っていないクリップが入ったもの。旧名「反映待ち」)。
 *
 * 記事の無い企画は `/dossiers` の「未記事化」に溜まるが、記事のある企画に足したクリップは
 * 一覧のどこにも出てこず探せなかった。ここで「記事に載っていないクリップ」を数えて、
 * 一覧の「入れていない素材」タブと、作業台の本文の上の知らせに使う。
 *
 * **判定は frontmatter の `dossier:` スナップショット (`loadNeedsSync`) を使わない。**
 * #41 のバックフィルで作った企画 (記事つき 299 本中 222 本) にはスナップショットが無く、
 * 今のクリップ運用で足す先はほとんどそちらなので。
 *
 * 代わりにアイテムごとに「追記の差分 (`planAppend`) がそれを足すものに出すか」を写して判定する。
 * 差分は 1 本ごとに素材の解決 (TikTok 等) を伴うので、一覧のために全企画で回せない。
 * **ここと差分の規則がずれると、差分に出ないのに反映待ちに居座る企画ができる** (片付ける手段が無い)。
 * テンプレートや `planAppend` の「既にある」「足さない」の規則を変えたら合わせること。
 *
 * - 抜粋 (本文 text の抜粋) は、引用を本文に足すテンプレート (ミーグリ・ライブ・言葉 (ブログ)) では
 *   **先頭行が本文にあるか**で見る。同じブログの 2 つ目の抜粋は、ブログが出典済みでも差分に出る。
 *   除外キーは `quote:<先頭行の指紋>`。運営ブログ (ひなたぼっこ日記) の抜粋は引用にならない
 * - ブログ画像・URL 付きの番組や動画は「関連メディア」の `【…】<アセットの題>^[n]` の行があるかで見る。
 *   画像自体は出典にならない (出典はブログ本文の 1 行) ので、出典だけで見ると載っている画像が全部未反映に見える
 * - それ以外 (トーク・本文を AI / 人が書くテンプレートの素材) は出典 (`ArticleSource`) になっているかで見る。
 *   出典は ID のほか URL でも突き合わせる (`planAppend` と同じ。URL だけの出典や、先頭画像が出典のブログがある)
 * - 行で足すテンプレート (`MEDIA_TEMPLATES`) では、そのブログに足す行が残っていなければ本文も数えない。
 *   差分はブログの出典を行に付けて出すので、行が全部外れると本文の出典も出てこない。
 *   ただし抜粋・メモつきの本文は残す (人が書いたものを黙って消さない。企画から外せば片付く)
 * - テンプレートが使わない素材は数えない: 言葉 (ブログ) は抜粋だけ、器のテンプレートの抜粋の無い本文は単独では載らない
 * - 公開リポジトリに載せられない機密のアセット (`PUBLISHABLE` の外) は数えない (組み立てで落ちる)
 * - アセットが見えない (上位機密) アイテム、外部リンク・外部画像は数えない
 * - 紐づく記事が複数あれば、どれかに載っていれば反映済み
 * - 本文を AI / 人が書くテンプレートでは、載っている出典へのクリップでも、記事に素材を取り込んだあと
 *   (`Article.materialsSyncedAt`) に入れたメモ・抜粋つきのものは未反映 (`isFreshClip`。組み込みの
 *   `loadFreshClips` と同じ)。組み込みを保存すると時刻が進んで消える。
 *   ただし本文に `^[n]` で足した出典の写し (`isAppliedSourceCopy`) は、もう載っているので数えない
 *
 * 2026-10-25 に本番データで、テンプレートが決まっている企画は差分の候補と一致することを確かめた。
 */
import { cache } from "react";
import type { ArticleTemplate, Prisma } from "@prisma/client";
import { logAudit } from "./audit";
import { withSession, type TransactionClient } from "@/lib/db";
import { exclusionKey, quoteHead } from "@/lib/meetgreet/append";
import { isStaffBlog, isTalk, normalizeSourceUrl } from "@/lib/article-workflow/render";
import { isAppliedSourceCopy, isFreshClip } from "@/lib/article-workflow/merge";
import { getTemplate } from "@/lib/article-workflow/templates";
import type { ActingUser } from "./article-workflow";
import { NOT_CLIP_POOL } from "./dossiers";
import { PUBLISHABLE } from "./dossier-materials";
import { againKey, skippedKey, storedExclusions } from "./material-skip";
import { TRAILING_FOOTNOTE } from "@/lib/articles/footnotes";

export interface PendingClip {
  itemId: string;
  assetId: string;
  title: string;
  kind: string;
  canonicalDate: Date | null;
  excerpt: string;
  /** アイテムのメモ。雑誌など本文の無い素材は、中身がここにしか無い */
  note: string;
  createdAt: Date;
  /** 機械で足すとき、差分に出てくるキー (知らせに出ていないものが一緒に入るかを見分ける) */
  planKeys: string[];
  /** 記事に入れるとき AI を呼ぶか。`maybe` は文字起こしなど中身しだい */
  ai: AiUse;
}

export type AiUse = "yes" | "no" | "maybe";

export interface PendingDossier {
  dossierId: string;
  title: string;
  /** 未反映のアイテム (新しく入れた順)。同じアセットを抜粋ごとに入れたものは別々に並ぶ */
  clips: PendingClip[];
  /** 未反映のアイテムを最後に入れた日時 (一覧の並び順) */
  latestAt: Date;
  /** 記事の種類が決まっていない (先に選ばないと記事に入れられない) */
  needsType: boolean;
}

export interface ItemRow {
  id: string;
  assetId: string | null;
  excerpt: string;
  note: string;
  createdAt: Date;
  asset: {
    kind: string;
    title: string;
    canonicalDate: Date | null;
    classification: string;
    sourceRecords: { sourceKind: string; title: string; url: string | null }[];
  } | null;
}

export interface DossierRow {
  id: string;
  title: string;
  articleTemplate: string | null;
  articleExclusions: unknown;
  meetGreet: { id?: string; articleExclusions: unknown } | null;
  live: { id?: string; articleExclusions: unknown } | null;
  articles: { id: string; materialsSyncedAt?: Date | null }[];
  items: ItemRow[];
}

/** 記事側の状態 (紐づく記事をまとめたもの) */
export interface ArticleState {
  citedAssets: Set<string>;
  /** `normalizeSourceUrl` 済み */
  citedUrls: Set<string>;
  bodies: string[];
  /** 紐づく記事の出典 (企画のアイテムがその写しかを見る) */
  sources?: { assetId: string | null; sourceNo: number | null; status: string; note: string; excerpt: string }[];
  /** 紐づく記事が素材を取り込んだ時刻のうち最も新しいもの (無ければ判定しない) */
  materialsSyncedAt?: Date | null;
}

/** 引用を本文に足すテンプレート。器のドシエは `articleTemplate` に器の種類が入っている */
const QUOTE_TEMPLATES = new Set(["meetgreet", "live", "quote_blog"]);
/** トーク・ブログ画像を「関連メディア」の行で足すテンプレート (行の有無で判定し、出典では見ない) */
const MEDIA_TEMPLATES = new Set(["meetgreet", "live", "outing", "item"]);

/** 本文の行の中身 (脚注番号を外したもの)。`planAppend` の `lineCore` と同じ */
function lineCores(bodies: string[]): string[] {
  return bodies.flatMap((b) => b.split("\n").map((l) => l.replace(TRAILING_FOOTNOTE, "").trim()));
}

type Verdict = "pending" | "done" | "ignored";

function itemIsTalk(assetId: string, asset: NonNullable<ItemRow["asset"]>): boolean {
  const src = asset.sourceRecords[0] ?? null;
  return isTalk({
    id: assetId,
    kind: asset.kind as never,
    title: asset.title,
    canonicalDate: null,
    sortAt: null,
    source: src ? { kind: src.sourceKind, title: src.title, url: src.url, publishedAt: null } : null,
    excerpts: [],
  });
}

/** 1 アイテムの判定。純粋関数 */
export function judgeItem(
  item: ItemRow,
  template: string | null,
  excluded: Set<string>,
  article: ArticleState,
  cores: string[],
  finishedBlogUrls: ReadonlySet<string>
): Verdict {
  if (excluded.has(skippedKey(item.id))) return "ignored";
  const verdict = judgeCitation(item, template, excluded, article, cores, finishedBlogUrls);
  // 載っている出典へのクリップでも、取り込んだあとのメモ・抜粋は AI に組み込ませる新しい素材
  if (
    verdict === "done" &&
    !!template &&
    getTemplate(template as ArticleTemplate)?.needsAi &&
    isFreshClip(item, article.materialsSyncedAt, excluded.has(againKey(item.id))) &&
    !isAppliedSourceCopy(item, article.sources ?? [])
  ) {
    return "pending";
  }
  return verdict;
}

/** 記事に載っているか (出典・本文の行・引用) だけで見た判定 */
function judgeCitation(
  item: ItemRow,
  template: string | null,
  excluded: Set<string>,
  article: ArticleState,
  cores: string[],
  finishedBlogUrls: ReadonlySet<string>
): Verdict {
  const asset = item.asset;
  if (!item.assetId || !asset) return "ignored";
  if (!PUBLISHABLE.has(asset.classification)) return "ignored";
  const src = asset.sourceRecords[0] ?? null;
  const talk = itemIsTalk(item.assetId, asset);
  const quotes = !!template && QUOTE_TEMPLATES.has(template);
  const assetExcluded = excluded.has(exclusionKey("source", item.assetId));
  const citedById = article.citedAssets.has(item.assetId);
  const cited = citedById || (!!src?.url && article.citedUrls.has(normalizeSourceUrl(src.url)));

  if (asset.kind === "text" && !talk) {
    if (quotes) {
      // 引用になるのは抜粋つきで、運営ブログでないものだけ。それ以外の本文は単独では載らない
      const head = quoteHead(item.excerpt);
      if (!head || isStaffBlog(src?.url)) return "ignored";
      if (excluded.has(exclusionKey("quote", item.excerpt))) return "ignored";
      return article.bodies.some((b) => b.includes(head)) ? "done" : "pending";
    }
    // 載っているかを先に見る (外したあとで本文に入れた素材に、メモを足したとき気づけるように)
    if (cited) return "done";
    if (assetExcluded) return "ignored";
    // 抜粋・メモを付けた本文は人が書いたものなので、黙って消さない (企画から外せば片付く)
    const handWritten = !!item.excerpt.trim() || !!item.note.trim();
    return src?.url && finishedBlogUrls.has(src.url) && !handWritten ? "ignored" : "pending";
  }
  // 言葉 (ブログ) は引用の元のブログだけを組み立てる。画像・トークは使わない
  if (template === "quote_blog") return "ignored";
  // トークは行の脚注が自分を指すので、ID で出典になっていれば載っている
  if (talk) return citedById ? "done" : assetExcluded ? "ignored" : "pending";
  // ブログ画像は「関連メディア」の行 (`blogImageLine`) で載る。行の形は `planAppend` の `hasLine` と同じく
  // 脚注を外した行全体で見る (`】` で題の前を区切り、`(1/11)` の付かない題の前方一致を避ける)
  const inBody = !!asset.title && cores.some((c) => c.endsWith(`】${asset.title}`));
  if (inBody) return "done";
  // 行で足すテンプレートでは、同じブログの本文が出典済みでも新しい画像は差分に出る。それ以外
  // (スナップ・言葉 (場面)・未設定) は画像も出典として提示され、URL で既存の出典に当たれば出ない
  if (!(template && MEDIA_TEMPLATES.has(template)) && cited) return "done";
  return assetExcluded ? "ignored" : "pending";
}

/**
 * これ以上足す行が残っていないブログの URL。`planAppend` は行の宛先の出典を出典だけでは提示しないので、
 * 本文のアイテムを反映待ちに残すと片付ける手段が無い。組み立てと同じく生の URL でまとめる
 */
function blogUrlsWithoutFreshLines(row: DossierRow, excluded: Set<string>, cores: string[]): Set<string> {
  const out = new Set<string>();
  if (!row.articleTemplate || !MEDIA_TEMPLATES.has(row.articleTemplate)) return out;
  const fresh = new Set<string>();
  for (const i of row.items) {
    const asset = i.asset;
    const url = asset?.sourceRecords[0]?.url;
    if (!i.assetId || !asset || !url || asset.kind === "text") continue;
    // 「入れない」にした画像は、組み立ての前に外れて無いのと同じ (残った本文は出典だけで差分に出る)
    if (excluded.has(skippedKey(i.id))) continue;
    if (!PUBLISHABLE.has(asset.classification) || itemIsTalk(i.assetId, asset)) continue;
    const lined = !!asset.title && cores.some((c) => c.endsWith(`】${asset.title}`));
    if (excluded.has(exclusionKey("source", i.assetId)) || lined) out.add(url);
    else fresh.add(url);
  }
  for (const url of fresh) out.delete(url);
  return out;
}

/** 差分 (`planAppend`) がこの素材を足すときのキー。「今後足さない」で外されていれば、戻すときに消す */
function planKeysOf(item: ItemRow): string[] {
  return [exclusionKey("source", item.assetId!), ...(quoteHead(item.excerpt) ? [exclusionKey("quote", item.excerpt)] : [])];
}

/** 記事に入れるとき AI を呼ぶか (`proposeMerge` の `writeSources` を、素材を読まずに見積もる) */
function aiUseOf(item: ItemRow, template: string | null, cited: Verdict): AiUse {
  if (!template || !getTemplate(template as ArticleTemplate)?.needsAi) return "no";
  if (cited === "done" || !MEDIA_TEMPLATES.has(template) || item.asset!.kind === "text") return "yes";
  if (item.asset!.kind === "image" || itemIsTalk(item.assetId!, item.asset!)) return "no";
  return item.excerpt.trim() || item.note.trim() ? "yes" : "maybe";
}

/** 純粋関数。記事の無い企画・未反映の無い企画は null */
export function computePending(row: DossierRow, article: ArticleState): PendingDossier | null {
  return pendingWith(row, article, new Set(storedExclusions(row)));
}

/** 除外の印ごとの、1 アイテムの判定をまとめて作る */
function judgeWith(row: DossierRow, article: ArticleState, excluded: Set<string>) {
  const cores = lineCores(article.bodies);
  const finishedBlogUrls = blogUrlsWithoutFreshLines(row, excluded, cores);
  return {
    item: (i: ItemRow) => judgeItem(i, row.articleTemplate, excluded, article, cores, finishedBlogUrls),
    citation: (i: ItemRow) => judgeCitation(i, row.articleTemplate, excluded, article, cores, finishedBlogUrls),
  };
}

function toClip(i: ItemRow, template: string | null, cited: Verdict): PendingClip {
  return {
    itemId: i.id,
    assetId: i.assetId!,
    title: i.asset!.title,
    kind: i.asset!.kind,
    canonicalDate: i.asset!.canonicalDate,
    excerpt: i.excerpt,
    note: i.note,
    createdAt: i.createdAt,
    planKeys: planKeysOf(i),
    ai: aiUseOf(i, template, cited),
  };
}

const newestFirst = (a: ItemRow, b: ItemRow) => b.createdAt.getTime() - a.createdAt.getTime();

function pendingWith(row: DossierRow, article: ArticleState, excluded: Set<string>): PendingDossier | null {
  if (row.articles.length === 0) return null;
  const judge = judgeWith(row, article, excluded);
  const clips = row.items
    .filter((i) => judge.item(i) === "pending")
    .sort(newestFirst)
    .map((i) => toClip(i, row.articleTemplate, judge.citation(i)));
  if (clips.length === 0) return null;
  return { dossierId: row.id, title: row.title, clips, latestAt: clips[0].createdAt, needsType: !row.articleTemplate };
}

/**
 * 「入れない」にしたので出てこない素材 (戻せるように見せる)。
 *
 * - アイテムの印 (`item:`) があるもの。ただし、そのあと人が本文に入れて載ったものは出さない。
 *   載っている素材のメモ・抜粋は、取り込んだ時刻が進んでも出し続ける (戻す所が消えないように)
 * - 差分で「今後足さない」にしたもの (`asset:` / `quote:`)。印が無ければ出るはずのものだけ
 */
export function computeSkipped(row: DossierRow, article: ArticleState): PendingClip[] {
  if (row.articles.length === 0) return [];
  const stored = new Set(storedExclusions(row));
  const now = judgeWith(row, article, stored);
  const bare = judgeWith(row, article, new Set());
  const needsAi = !!row.articleTemplate && !!getTemplate(row.articleTemplate as ArticleTemplate)?.needsAi;
  return row.items
    .filter((i) => {
      const verdict = bare.item(i);
      if (stored.has(skippedKey(i.id))) {
        if (verdict !== "done") return verdict === "pending";
        return needsAi && isFreshClip(i, null, true) && !isAppliedSourceCopy(i, article.sources ?? []);
      }
      return verdict === "pending" && now.item(i) !== "pending" && planKeysOf(i).some((k) => stored.has(k));
    })
    .sort(newestFirst)
    .map((i) => toClip(i, row.articleTemplate, bare.citation(i)));
}

const DOSSIER_SELECT = {
  id: true,
  title: true,
  articleTemplate: true,
  articleExclusions: true,
  meetGreet: { select: { id: true, articleExclusions: true } },
  live: { select: { id: true, articleExclusions: true } },
  articles: { select: { id: true, materialsSyncedAt: true } },
  items: {
    where: { kind: "asset_ref" },
    select: {
      id: true,
      assetId: true,
      excerpt: true,
      note: true,
      createdAt: true,
      asset: {
        select: {
          kind: true,
          title: true,
          canonicalDate: true,
          classification: true,
          // 組み立てと同じ 1 件 (`dossier-materials.ts` の ASSET_SELECT)
          sourceRecords: {
            select: { sourceKind: true, title: true, url: true },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: 1,
          },
        },
      },
    },
  },
} satisfies Prisma.DossierSelect;

/** 最も新しい時刻。どれも無ければ null */
function latest(dates: (Date | null)[]): Date | null {
  const ts = dates.flatMap((d) => (d ? [d.getTime()] : []));
  return ts.length ? new Date(Math.max(...ts)) : null;
}

/** 企画と、その記事の状態。`dossierId` を渡すとその 1 本だけ */
async function loadStates(tx: TransactionClient, dossierId?: string): Promise<{ row: DossierRow; state: ArticleState }[]> {
  const rows = await tx.dossier.findMany({
    where: { ...NOT_CLIP_POOL, articles: { some: {} }, ...(dossierId ? { id: dossierId } : {}) },
    select: DOSSIER_SELECT,
  });
  const articleIds = rows.flatMap((r) => r.articles.map((a) => a.id));
  if (articleIds.length === 0) return [];
  // ArticleSource は保護テーブル。withSession の中で引く (素の prisma だと無言で 0 行 = 全部未反映に見える)
  const sources = await tx.articleSource.findMany({
    where: { articleId: { in: articleIds } },
    select: { articleId: true, assetId: true, url: true, sourceNo: true, status: true, note: true, excerpt: true },
  });
  const sourcesByArticle = new Map<string, typeof sources>();
  for (const s of sources) sourcesByArticle.set(s.articleId, [...(sourcesByArticle.get(s.articleId) ?? []), s]);
  const stateOf = (r: DossierRow, bodyById: Map<string, string>): ArticleState => {
    const mine = r.articles.flatMap((a) => sourcesByArticle.get(a.id) ?? []);
    return {
      citedAssets: new Set(mine.flatMap((s) => (s.assetId ? [s.assetId] : []))),
      citedUrls: new Set(mine.flatMap((s) => (s.url ? [normalizeSourceUrl(s.url)] : []))),
      bodies: r.articles.map((a) => bodyById.get(a.id) ?? ""),
      sources: mine,
      materialsSyncedAt: latest(r.articles.map((a) => a.materialsSyncedAt ?? null)),
    };
  };
  // **本文は要る企画の分だけ引く。** 本文が無いと仮定して未反映が残る企画 (= 本文に行や抜粋が
  // 載っていれば反映済みになりうる) だけ。全記事 (約 300 本) の本文を毎回運ぶと、一覧の表示が遅くなる
  const needBodies = dossierId ? rows : rows.filter((r) => computePending(r, stateOf(r, new Map())) !== null);
  const articles = needBodies.length
    ? await tx.article.findMany({
        where: { id: { in: needBodies.flatMap((r) => r.articles.map((a) => a.id)) } },
        select: { id: true, body: true },
      })
    : [];
  const bodyById = new Map(articles.map((a) => [a.id, a.body]));
  return needBodies.map((row) => ({ row, state: stateOf(row, bodyById) }));
}

/** 入れていない素材のある企画を、素材を最後に入れた日が新しい順で返す */
export async function listPendingDossiers(user: ActingUser): Promise<PendingDossier[]> {
  const states = await withSession(user, (tx) => loadStates(tx));
  return states
    .map(({ row, state }) => computePending(row, state))
    .filter((p): p is PendingDossier => !!p)
    .sort((a, b) => b.latestAt.getTime() - a.latestAt.getTime());
}

export interface DossierMaterialState {
  /** 記事に入れていない素材 */
  clips: PendingClip[];
  /** 「入れない」にした素材 */
  skipped: PendingClip[];
}

function materialState(found: { row: DossierRow; state: ArticleState } | undefined): DossierMaterialState {
  if (!found) return { clips: [], skipped: [] };
  return { clips: computePending(found.row, found.state)?.clips ?? [], skipped: computeSkipped(found.row, found.state) };
}

/** 企画 1 本の、入れていない素材と「入れない」にした素材。1 回の描画で 2 か所から呼ぶので覚えておく */
export const getDossierMaterialState = cache(async (user: ActingUser, dossierId: string): Promise<DossierMaterialState> => {
  return materialState((await withSession(user, (tx) => loadStates(tx, dossierId)))[0]);
});

/** 印を書く。`updatedAt` を進めない素の SQL (`article-generate.ts` の `writeExclusions` と同じ理由) */
async function writeStored(tx: TransactionClient, row: DossierRow, next: string[]): Promise<void> {
  const json = JSON.stringify(next);
  const written = row.meetGreet
    ? await tx.$executeRaw`UPDATE "MeetGreet" SET "articleExclusions" = ${json}::jsonb WHERE "id" = ${row.meetGreet.id}`
    : row.live
      ? await tx.$executeRaw`UPDATE "Live" SET "articleExclusions" = ${json}::jsonb WHERE "id" = ${row.live.id}`
      : await tx.$executeRaw`UPDATE "Dossier" SET "articleExclusions" = ${json}::jsonb WHERE "id" = ${row.id}`;
  if (written === 0) throw new Error("企画を更新できませんでした (権限が変わったか削除されています)");
}

/** 続けて押したときに、先の 1 件を古い値で書き戻さないよう、企画の行を押さえて読む */
async function lockState(tx: TransactionClient, dossierId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Dossier" WHERE "id" = ${dossierId} FOR UPDATE`;
  return (await loadStates(tx, dossierId))[0];
}

/** 「入れない」・元に戻す で、印がどう変わるか */
export function nextMarks(stored: string[], clip: Pick<PendingClip, "itemId" | "planKeys">, skip: boolean): string[] {
  const own = [skippedKey(clip.itemId), againKey(clip.itemId)];
  const rest = stored.filter((k) => !own.includes(k));
  return skip ? [...rest, own[0]] : [...rest.filter((k) => !clip.planKeys.includes(k)), own[1]];
}

/**
 * 素材を「入れない」にする・元に戻す。記事には触らない。**編集できるかは呼ぶ側で確かめる。**
 * 今の状態から外れていれば (ほかの画面で入れた・戻した) 何も書かずに false
 */
export async function setMaterialSkipped(user: ActingUser, dossierId: string, itemId: string, skip: boolean): Promise<boolean> {
  const done = await withSession(user, async (tx) => {
    const found = await lockState(tx, dossierId);
    const { clips, skipped } = materialState(found);
    const clip = (skip ? clips : skipped).find((c) => c.itemId === itemId);
    if (!found || !clip) return false;
    await writeStored(tx, found.row, nextMarks(storedExclusions(found.row), clip, skip));
    return true;
  });
  if (done) {
    await logAudit({
      actorId: user.id,
      action: skip ? "dossier.material.skip" : "dossier.material.restore",
      targetType: "Dossier",
      targetId: dossierId,
      metadata: { itemId },
    });
  }
  return done;
}

/** 組み込み (`saveMerge`) を保存したあとの後片付けに要るもの */
export interface MergeLeftovers {
  /** 素材を読む前の時刻。これより後に入れたものは見ていないので触らない */
  readAt: Date;
  /** 使わなかった出典・消した行のキー (`exclusionKey`) */
  unusedKeys: readonly string[];
  /** 使わなかった、載っている出典へのメモ・抜粋 */
  unusedItemIds: readonly string[];
  /** 案を作ったときにあった `again:` の印 (使い終わったので消す) */
  readAgain: readonly string[];
  /** まだ記事に載っていない残りも「入れない」にする (出典を足せなかったときは false = 残して、やり直せるように) */
  restToo: boolean;
}

/**
 * 組み込みで使わなかった素材を、アイテムごとに「入れない」にする (あとで 1 件ずつ戻せる)。純粋関数。
 * 企画のアイテムに無いもの (購入リンクなど) は、差分の「今後足さない」のキーのまま残す
 */
export function leftoverMarks(row: DossierRow, article: ArticleState, input: MergeLeftovers): { next: string[]; added: string[] } {
  const stored = storedExclusions(row).filter((k) => !input.readAgain.includes(k));
  const pending = new Set(input.restToo ? pendingWith(row, article, new Set(stored))?.clips.map((c) => c.itemId) : []);
  const unused = new Set(input.unusedKeys);
  const inDossier = new Set(row.items.flatMap((i) => (i.assetId ? [exclusionKey("source", i.assetId)] : [])));
  const items = row.items.filter(
    (i) =>
      i.assetId &&
      i.createdAt <= input.readAt &&
      (pending.has(i.id) || input.unusedItemIds.includes(i.id) || unused.has(exclusionKey("source", i.assetId)))
  );
  const added = [...items.map((i) => skippedKey(i.id)), ...[...unused].filter((k) => !inDossier.has(k))].filter((k) => !stored.includes(k));
  return { next: [...stored, ...added], added };
}

/** `leftoverMarks` を書く。足した印を返す */
export async function skipMergeLeftovers(user: ActingUser, dossierId: string, input: MergeLeftovers): Promise<string[]> {
  return withSession(user, async (tx) => {
    const found = await lockState(tx, dossierId);
    if (!found) return [];
    const { next, added } = leftoverMarks(found.row, found.state, input);
    if (added.length > 0 || next.length !== storedExclusions(found.row).length) await writeStored(tx, found.row, next);
    return added;
  });
}
