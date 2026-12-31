/**
 * 見返す画面のブログの並びと絞り込み (docs/look-back-design.md)。DB を触らない。
 * 一覧・読む画面・続きからが同じものを使うので、どこから開いても並びが同じになる。
 */
import { markedBy, MARK_STATES, matchesMark, parseMarkFilter, putMarkFilter, type Marked, type MarkFilter, type MarkState } from "./marks";

export { countDone, countRead } from "./marks";

/** 坂井新奈のブログ / 新奈の話が出るほかのメンバーのブログ。それ以外はメンバーの entityId */
export const NINA_BLOGS = "nina";
export const MENTION_BLOGS = "mention";

/** 今までの「クリップし切った」を見せる観点。印は MaterialClipStatus がそのまま持つ */
export const MATERIAL_VIEWPOINT = "material";

export interface Viewpoint {
  id: string;
  name: string;
  /** 使わなくした観点。印は残っている */
  archived: boolean;
}

/** `clips` は言葉かメモのあるクリップ */
export interface BlogRow extends Marked {
  id: string;
  title: string;
  /** 書いた人 */
  by: string;
  /** 投稿日 (JST, YYYY-MM-DD) */
  date: string | null;
  /** この素材を出典にして、本文に入れた記事がある */
  quoted: boolean;
  /** 途中で離れた所。0 は無し */
  position: number;
}

export const BLOG_STATES = MARK_STATES;
export type BlogState = MarkState;
export const BLOG_ORDERS = ["old", "new", "stale"] as const;
export type BlogOrder = (typeof BLOG_ORDERS)[number];

export interface BlogFilter extends MarkFilter {
  who: string;
  order: BlogOrder;
  /** "2026" か "2026-03"。空は全部 */
  ym: string;
}

export const DEFAULT_FILTER: BlogFilter = { who: NINA_BLOGS, state: "all", order: "old", ym: "", viewpoint: "", at: 0 };

type Query = Record<string, string | string[] | undefined>;
const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
const ID = /^[a-zA-Z0-9_-]{1,64}$/;

export function parseFilter(q: Query): BlogFilter {
  const text = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : "");
  return {
    who: ID.test(text("who")) ? text("who") : NINA_BLOGS,
    ...parseMarkFilter(q),
    order: oneOf(BLOG_ORDERS, q.order, "old"),
    ym: /^\d{4}(-\d{2})?$/.test(text("ym")) ? text("ym") : "",
  };
}

/** 既定と同じものは書かない。`via` にも残すので短く */
export function filterQuery(f: BlogFilter): string {
  const p = new URLSearchParams();
  if (f.who !== NINA_BLOGS) p.set("who", f.who);
  if (f.order !== "old") p.set("order", f.order);
  if (f.ym) p.set("ym", f.ym);
  putMarkFilter(p, f);
  return p.toString();
}

/** 一覧の観点は「今の観点」(Cookie) で決まるので、URL には書かない */
export const listHref = (f: BlogFilter) => {
  const q = filterQuery({ ...f, viewpoint: "", at: 0 });
  return q ? `/look-back/blog?${q}` : "/look-back/blog";
};

export function readHref(id: string, via: string): string {
  return `/look-back/blog/read?id=${encodeURIComponent(id)}${via ? `&${via}` : ""}`;
}

const byDate = (a: BlogRow, b: BlogRow) => (a.date ?? "").localeCompare(b.date ?? "") || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function arrange(rows: readonly BlogRow[], f: BlogFilter): BlogRow[] {
  const list = rows.filter((r) => (!f.ym || r.date?.startsWith(f.ym)) && matchesMark(r, f));
  if (f.order === "new") return list.sort((a, b) => byDate(b, a));
  if (f.order === "old") return list.sort(byDate);
  // 前に読んだのが古い順。並びを決めた後に読んだものは前の日時が分からないので、読んだ順で先頭に置く。まだ読んでいないものは最後
  const rank = (r: BlogRow) => (!r.readAt ? 2 : markedBy(r.readAt, f.at) ? 1 : 0);
  return list.sort((a, b) => rank(a) - rank(b) || (a.readAt ?? "").localeCompare(b.readAt ?? "") || byDate(a, b));
}

export const STATE_LABELS: Record<BlogState, string> = {
  all: "全部",
  unread: "まだ読んでいない",
  noclip: "クリップがまだ無い",
  undone: "まだ",
  done: "済み",
};
export const ORDER_LABELS: Record<BlogOrder, string> = { old: "古い順", new: "新しい順", stale: "前に読んだのが古い順" };

/** 「2026-03」→「2026年3月」 */
export const ymLabel = (ym: string) => (ym.length === 4 ? `${ym}年` : `${ym.slice(0, 4)}年${Number(ym.slice(5))}月`);

/** 今の並びの名前。読む画面の題の下に出す */
export function filterLabel(f: BlogFilter, who: string, viewpoint: string | null): string {
  const state = f.state === "all" ? "" : f.state === "undone" || f.state === "done" ? `「${viewpoint ?? "観点"}」は${STATE_LABELS[f.state]}` : STATE_LABELS[f.state];
  return [who, state, f.ym && ymLabel(f.ym), ORDER_LABELS[f.order]].filter(Boolean).join("・");
}

/** 絞り込みに出す年と月。新しい順 */
export function monthsOf(rows: readonly BlogRow[]): { year: string; months: string[] }[] {
  const months = [...new Set(rows.flatMap((r) => (r.date ? [r.date.slice(0, 7)] : [])))].sort().reverse();
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  return years.map((year) => ({ year, months: months.filter((m) => m.startsWith(year)) }));
}
