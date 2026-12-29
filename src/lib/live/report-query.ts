/**
 * ライブのレポを X で探す条件 (純粋関数。画面からも読む)。
 *
 * **「本人の名前か呼び名のどれか」AND「ライブのハッシュタグのどれか」。** 名前だけ・呼び名だけの投稿は
 * タグと一緒のときだけ拾う。タグが無いライブは、関係ない投稿を拾わないよう `#坂井新奈` だけで集める。
 */
import { addDaysToDateString } from "@/lib/utils";
import { jsonStringArray, MEETGREET_PERSON_NAME, REPORT_WINDOW_DAYS } from "@/lib/meetgreet/config";
import { buildQuery, type HashtagGroup } from "@/lib/twitter/x-search";

/**
 * 本人を指す言葉。**足すときはここに 1 行足す** (次の収集から効く)。
 * 選び方: 集めたレポ 2,080 件 (2026-12) で、出てきた投稿がどれも本人のことだったもの。
 * 「にいたん」は入れない (「会場にいたんだけど」に当たり、22 件中 7 件が無関係だった)。
 * 「にぃな」も入れない (「坂井新奈」が無い 13 件は、どれもミーグリのタグ「#にぃなとーく」などの一部だった)
 */
export const REPORT_PERSON_WORDS = [MEETGREET_PERSON_NAME, "にぃたん", "にーたん", "新奈ちゃん", "新奈"];

/** X の全期間検索の、検索文の長さの上限 (文字) */
export const MAX_ARCHIVE_QUERY = 1024;

export interface ReportSearch {
  groups: HashtagGroup[];
  groupOp: "or";
  extra: string;
}

/** 条件の組み立てに要る、収集 (`RepoCollection`) の列 */
export interface StoredReportSearch {
  groups: unknown;
  groupOp: string;
  query: string;
  extra: string;
  excludeRetweets: boolean;
  langJa: boolean;
}

const cleanTags = (tags: readonly string[]) => [...new Set(tags.map((t) => t.trim().replace(/^#/, "")).filter(Boolean))];

const personClause = () => `(#${MEETGREET_PERSON_NAME} OR ${REPORT_PERSON_WORDS.map((w) => `"${w}"`).join(" OR ")})`;
/** 言葉の一覧が今と違う頃に保存したものにも当たるように、頭の形だけを見る */
const PERSON_CLAUSE = new RegExp(`^\\(#${MEETGREET_PERSON_NAME} OR "[^()]*\\)\\s*`);

/** タグから組む条件。`userExtra` は人が収集に足した追加条件 (あれば後ろに残す) */
export function liveReportSearch(tags: readonly string[], userExtra = ""): ReportSearch {
  const clean = cleanTags(tags);
  if (clean.length === 0) {
    return { groups: [{ tags: [MEETGREET_PERSON_NAME], op: "and" }], groupOp: "or", extra: userExtra };
  }
  return {
    groups: [{ tags: clean, op: "or" }],
    groupOp: "or",
    extra: [personClause(), userExtra].filter(Boolean).join(" "),
  };
}

/** 2026-12 までの形 (`#坂井新奈` AND 各タグ、タグ間は OR)。保存済みの収集を見分けるためだけに残す */
function oldGroups(tags: readonly string[]): HashtagGroup[] {
  return cleanTags(tags).map((t) => ({ tags: [MEETGREET_PERSON_NAME, t], op: "and" }));
}

/** 収集の追加条件から、こちらが入れた名前の条件を除いたもの */
export const userExtraOf = (extra: string) => extra.replace(PERSON_CLAUSE, "").trim();

/** いいね数の下限。専用の列は持たず、追加条件 (`extra`) に X の `min_likes:N` として入れる */
const MIN_LIKES = /(^|\s)min_likes:(\d+)(?=\s|$)/g;
export const MAX_REPORT_MIN_LIKES = 100_000;

export function minLikesOf(extra: string): number | null {
  const m = [...extra.matchAll(MIN_LIKES)].at(-1);
  return m ? Number(m[2]) : null;
}

/** 追加条件のいいね数の下限だけを差し替える。null なら外す。ほかの条件は残す */
export function withMinLikes(extra: string, min: number | null): string {
  const rest = extra.replace(MIN_LIKES, "").trim();
  return [rest, min === null ? "" : `min_likes:${min}`].filter(Boolean).join(" ");
}

const sameGroups = (a: unknown, b: HashtagGroup[]) =>
  Array.isArray(a) &&
  a.length === b.length &&
  b.every((g, i) => {
    const x = a[i] as Partial<HashtagGroup> | null;
    return x?.op === g.op && Array.isArray(x.tags) && x.tags.length === g.tags.length && g.tags.every((t, j) => x.tags![j] === t);
  });

/**
 * 保存済みの条件が、このタグから自動で組んだままか。違えば人の手直し (検索文だけを直したもの・
 * ほかの条件で作った収集をつないだもの) なので、上書きしない。空の条件は失うものが無いので自動とみなす
 */
export function isAutoReportSearch(c: StoredReportSearch, tags: readonly string[]): boolean {
  if (!c.query.trim()) return true;
  const tagged = cleanTags(tags).length > 0;
  const isNew = sameGroups(c.groups, liveReportSearch(tags).groups) && (!tagged || PERSON_CLAUSE.test(c.extra));
  // タグが無いときは前の形も今の形と同じ。空の groups (言葉だけの収集) と取り違えないよう、比べない
  if (!isNew && !(tagged && sameGroups(c.groups, oldGroups(tags)))) return false;
  const op = c.groupOp === "and" ? "and" : "or";
  return c.query === buildQuery(c.groups as HashtagGroup[], op, c.excludeRetweets, c.langJa, c.extra);
}

/**
 * 収集で実際に X に聞く検索文と期間 (新しい順)。ライブにつながっていれば、自動の条件は今の呼び名の一覧で
 * 組み直し (手直しされたものはそのまま)、期間は公演ごとに分ける。ほかの収集は保存してあるとおり
 */
export function collectionPlan(
  c: StoredReportSearch & {
    startDate: string | null;
    endDate: string | null;
    live: { reportTags: unknown; performances: { date: string }[] } | null;
  }
): { query: string; periods: { startDate: string | null; endDate: string | null }[] } {
  const saved = { query: c.query, periods: [{ startDate: c.startDate, endDate: c.endDate }] };
  if (!c.live) return saved;
  const tags = jsonStringArray(c.live.reportTags);
  if (isAutoReportSearch(c, tags)) {
    const s = liveReportSearch(tags, userExtraOf(c.extra));
    saved.query = buildQuery(s.groups, s.groupOp, c.excludeRetweets, c.langJa, s.extra);
  }
  return c.live.performances.length > 0 ? { ...saved, periods: reportWindows(c.live.performances.map((p) => p.date)) } : saved;
}

/** `collectionPlan` に要る列 */
export const COLLECTION_PLAN_SELECT = {
  groups: true,
  groupOp: true,
  query: true,
  extra: true,
  excludeRetweets: true,
  langJa: true,
  startDate: true,
  endDate: true,
  live: { select: { reportTags: true, performances: { select: { date: true } } } },
} as const;

/** 画面に出す「何で集めるか」 */
export function describeReportSearch(tags: readonly string[], minLikes: number | null = null): string {
  const clean = cleanTags(tags);
  const likes = minLikes === null ? "" : `いいねが ${minLikes} 以上で、`;
  if (clean.length === 0) return `${likes}#${MEETGREET_PERSON_NAME} の付いた投稿`;
  return `${likes}「${REPORT_PERSON_WORDS.join("」「")}」のどれかと、${clean.map((t) => `#${t}`).join(" ")} のどれかが入った投稿`;
}

/**
 * 集める期間。公演ごとに当日〜翌日で、続いた日はまとめる。新しい順 (上限で止まったら古い側が欠ける)。
 * 初日から最終日までを通しで集めると、間の空いたツアーで公演と関係ない日の投稿にも費用がかかる
 */
export function reportWindows(dates: readonly string[]): { startDate: string; endDate: string }[] {
  const out: { startDate: string; endDate: string }[] = [];
  for (const startDate of [...new Set(dates)].sort()) {
    const endDate = addDaysToDateString(startDate, REPORT_WINDOW_DAYS);
    const last = out[out.length - 1];
    if (last && startDate <= addDaysToDateString(last.endDate, 1)) last.endDate = endDate;
    else out.push({ startDate, endDate });
  }
  return out.reverse();
}
