/**
 * 見返すものに共通の印と絞り込み (docs/look-back-design.md)。DB を触らない。
 * ブログは 1 本、トークは 1 日、動画は 1 本 (ライブは全編の映像 1 本) が 1 件で、どれも同じ形の印を持つ
 */
export interface Marked {
  /** クリップの数と、最初に付けた日時 */
  clips: number;
  clippedAt: string | null;
  /** 終わりまで読んだ・見た最後の日時 (自分だけ) */
  readAt: string | null;
  /** クリップし切った観点 → 付けた日時 */
  done: Record<string, string>;
}

export const MARK_STATES = ["all", "unread", "noclip", "undone", "done"] as const;
export type MarkState = (typeof MARK_STATES)[number];

export interface MarkFilter {
  state: MarkState;
  /** undone / done で見る観点 */
  viewpoint: string;
  /**
   * 並びを決めた時刻 (ミリ秒)。これより後に付いた印では、並びから消さない。
   * 「まだ読んでいない」を読み進めても、前に戻れて、n / N の数も動かない
   */
  at: number;
}

type Query = Record<string, string | string[] | undefined>;
const ID = /^[a-zA-Z0-9_-]{1,64}$/;

/** 観点を選んでいない「まだ / 済み」は決められないので、全部にする */
export function parseMarkFilter(q: Query): MarkFilter {
  const viewpoint = typeof q.vp === "string" && ID.test(q.vp) ? q.vp : "";
  const state = MARK_STATES.find((s) => s === q.state) ?? "all";
  const at = Number(typeof q.at === "string" ? q.at : "");
  return { state: !viewpoint && needsViewpoint(state) ? "all" : state, viewpoint, at: Number.isSafeInteger(at) && at > 0 ? at : 0 };
}

export const needsViewpoint = (state: string) => state === "undone" || state === "done";

/** 既定と同じものは書かない */
export function putMarkFilter(p: URLSearchParams, f: MarkFilter): void {
  if (f.state !== "all") p.set("state", f.state);
  if (f.viewpoint && needsViewpoint(f.state)) p.set("vp", f.viewpoint);
  if (f.at) p.set("at", String(f.at));
}

/** その時刻までに付いていた印だけを数える */
export const markedBy = (iso: string | null | undefined, at: number) => !!iso && (!at || Date.parse(iso) <= at);

export function matchesMark(r: Marked, f: MarkFilter): boolean {
  if (f.state === "unread") return !markedBy(r.readAt, f.at);
  if (f.state === "noclip") return r.clips === 0 || !markedBy(r.clippedAt, f.at);
  if (f.state === "undone") return !markedBy(r.done[f.viewpoint], f.at);
  if (f.state === "done") return !!r.done[f.viewpoint];
  return true;
}

export const countDone = (rows: readonly Marked[], viewpoint: string) => rows.filter((r) => r.done[viewpoint]).length;
export const countRead = (rows: readonly Marked[]) => rows.filter((r) => r.readAt).length;

/** その観点でいちばん後に付いた印の時刻 (無ければ 0)。並びを決める時刻をこれ以上にすると、済んだものが「まだ」の並びに残らない */
export const lastDoneAt = (rows: readonly Marked[], viewpoint: string) => Math.max(0, ...rows.flatMap((r) => (r.done[viewpoint] ? [Date.parse(r.done[viewpoint])] : [])));

/** 絞り込みに並べるもの。「まだ / 済み」は、観点を選んでいるときだけ */
export function stateChoices(labels: Record<"all" | "unread" | "noclip", string>, viewpoint: string | null): { value: MarkState; label: string }[] {
  return [
    { value: "all", label: labels.all },
    { value: "unread", label: labels.unread },
    { value: "noclip", label: labels.noclip },
    ...(viewpoint ? [{ value: "undone" as const, label: `「${viewpoint}」はまだ` }, { value: "done" as const, label: `「${viewpoint}」は済み` }] : []),
  ];
}
