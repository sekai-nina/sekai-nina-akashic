/** 動画の印と絞り込み (docs/look-back-design.md「動画」)。DB を触らない */
import { matchesMark, putMarkFilter, type Marked, type MarkFilter, type MarkState } from "@/lib/look-back/marks";
import { watchGroup } from "./groups";
import { versionsOf, type WatchVideo } from "./video";

export interface VideoMark extends Marked {
  /** 続きの時刻 (秒)。0 は無し */
  position: number;
  /** 続きが、まとめた動画のどれのものか (`WatchVideo.cut`)。1 本だけの行には無い */
  cut?: string;
  /** 見た・離れたのどちらかを最後に記録した日時 */
  seenAt: string | null;
}
export const NO_VIDEO_MARK: VideoMark = { clips: 0, clippedAt: null, readAt: null, done: {}, position: 0, seenAt: null };

/**
 * 1 行分の印。まとめた動画のどれかを見たら「見た」、続きは最後に見た方、クリップは合わせた数。
 * 「クリップし切った」は行に 1 つなので、1 つ目の印を使う。1 本ずつ付けるまとまりでは、全部に付いたら済み
 */
export function rowMark(v: WatchVideo, marks: Record<string, VideoMark>): VideoMark {
  const first = marks[v.id] ?? NO_VIDEO_MARK;
  if (!v.others) return first;
  const all = versionsOf(v).map((x): VideoMark => ({ ...(marks[x.id] ?? NO_VIDEO_MARK), cut: x.cut }));
  const last = all.reduce((a, b) => ((b.seenAt ?? "") > (a.seenAt ?? "") ? b : a));
  const earliest = (key: "readAt" | "clippedAt") => all.flatMap((m) => m[key] ?? []).sort()[0] ?? null;
  const done = watchGroup(v.group)!.doneEach ? Object.fromEntries(Object.entries(first.done).filter(([viewpoint]) => all.every((m) => m.done[viewpoint]))) : first.done;
  return { clips: all.reduce((n, m) => n + m.clips, 0), clippedAt: earliest("clippedAt"), readAt: earliest("readAt"), done, position: last.position, seenAt: last.seenAt, ...(last.position > 0 && { cut: last.cut }) };
}
export const rowMarks = (videos: WatchVideo[], marks: Record<string, VideoMark>): Record<string, VideoMark> => Object.fromEntries(videos.map((v) => [v.id, rowMark(v, marks)]));

export const VIDEO_STATE_LABELS = { all: "全部", unread: "まだ見ていない", noclip: "クリップがまだ無い" };

export const videoQuery = (f: MarkFilter): string => {
  const p = new URLSearchParams();
  if (f.state !== "all") putMarkFilter(p, f);
  return p.toString();
};

/** 絞った並び。開いている 1 本が当てはまらなければ、全部の並びに戻す */
export function videoSequence(videos: WatchVideo[], marks: Record<string, VideoMark>, f: MarkFilter, id: string): WatchVideo[] {
  const list = videos.filter((v) => matchesMark(marks[v.id] ?? NO_VIDEO_MARK, f));
  return list.some((v) => v.id === id) ? list : videos;
}

/**
 * 一覧の並び (新しい順) を、見る順に直す。上から見るもの (Blu-ray) はそのまま、ほかは古い方から
 * (「次」が新しい方へ進むのと同じ向き)。短い動画と、再生できないものは後ろ
 */
export function viewingOrder<T extends Pick<WatchVideo, "group" | "clip" | "by">>(videos: readonly T[]): T[] {
  const list = videos[0] && watchGroup(videos[0].group)!.downward ? [...videos] : [...videos].reverse();
  return list.sort((a, b) => Number(!a.by) - Number(!b.by) || Number(a.clip) - Number(b.clip));
}

/** 今の並びの名前 */
export const videoStateLabel = (state: MarkState, viewpoint: string | null): string =>
  state === "undone" || state === "done" ? `「${viewpoint ?? "観点"}」は${state === "done" ? "済み" : "まだ"}` : VIDEO_STATE_LABELS[state];

/** 続きの時刻。この端末の控えと、サーバーの記録の、新しい方 */
export function resumeAt(mark: Pick<VideoMark, "position" | "seenAt"> | undefined, local: { at: number; t: number } | undefined): number {
  const saved = mark?.seenAt ? Date.parse(mark.seenAt) : 0;
  return local && (local.t > saved || !saved) ? local.at : (mark?.position ?? 0);
}

/** 1 つのライブの映像 (公演ごと・定点カメラなど) をまとめて、一覧の絞り込みに当たるか。動画の無いライブは「全部」にだけ出る */
export function matchesAny(marks: VideoMark[], f: MarkFilter): boolean {
  if (f.state === "all") return true;
  if (f.state === "done") return marks.length > 0 && marks.every((m) => matchesMark(m, f));
  return marks.some((m) => matchesMark(m, f));
}
