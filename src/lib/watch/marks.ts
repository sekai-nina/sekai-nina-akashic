/** 動画の印と絞り込み (docs/look-back-design.md「動画」)。DB を触らない */
import { matchesMark, putMarkFilter, type Marked, type MarkFilter, type MarkState } from "@/lib/look-back/marks";
import type { WatchVideo } from "./video";

export interface VideoMark extends Marked {
  /** 続きの時刻 (秒)。0 は無し */
  position: number;
  /** 見た・離れたのどちらかを最後に記録した日時 */
  seenAt: string | null;
}
export const NO_VIDEO_MARK: VideoMark = { clips: 0, clippedAt: null, readAt: null, done: {}, position: 0, seenAt: null };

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

/** 今の並びの名前 */
export const videoStateLabel = (state: MarkState, viewpoint: string | null): string =>
  state === "undone" || state === "done" ? `「${viewpoint ?? "観点"}」は${state === "done" ? "済み" : "まだ"}` : VIDEO_STATE_LABELS[state];

/** 続きの時刻。この端末の控えと、サーバーの記録の、新しい方 */
export function resumeAt(mark: Pick<VideoMark, "position" | "seenAt"> | undefined, local: { at: number; t: number } | undefined): number {
  const saved = mark?.seenAt ? Date.parse(mark.seenAt) : 0;
  return local && (local.t > saved || !saved) ? local.at : (mark?.position ?? 0);
}

/** 1 本のライブの何公演かをまとめて、一覧の絞り込みに当たるか。動画の無いライブは「全部」にだけ出る */
export function matchesAny(marks: VideoMark[], f: MarkFilter): boolean {
  if (f.state === "all") return true;
  if (f.state === "done") return marks.length > 0 && marks.every((m) => matchesMark(m, f));
  return marks.some((m) => matchesMark(m, f));
}
