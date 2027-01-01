"use client";

import { useSyncExternalStore } from "react";
import type { BlogRow } from "@/lib/look-back/blogs";
import { writesDone } from "@/lib/look-back/write";
import { talkMarkKey, type TalkDayRow } from "@/lib/look-back/talks";
import type { VideoMark } from "@/lib/watch/marks";

/**
 * この画面を開いてから読んだ分。Next は前に開いた画面を 5 分ほど手元から出す (`staleTimes`) ので、
 * 一覧や「続き」に戻ったときに、読んだばかりの印が古いまま出ないように重ねる
 */
interface Read { readAt: string | null; position: number }
export interface LastRead {
  id: string;
  title: string;
  /** 途中なら離れた所、終わりまで読んだら 0 */
  position: number;
  via: string;
  at: string;
  /** 同じ並びの次の 1 本 */
  next: { id: string; title: string } | null;
}
/** 素材 → 観点 → 押した後の状態。描き直しが届く前に前後へ動いても、押した印が見えるように */
type Marks = ReadonlyMap<string, Record<string, boolean>>;
/** トークの 1 日 (`talkMarkKey`) → 読んだ・離れた所と、その日時 */
export interface TalkRead { readAt: string | null; position: number; seenAt: string; via: string }
/** 動画 (assetId) → 見た・離れた所と、その日時 */
type VideoRead = Pick<VideoMark, "readAt" | "position"> & { seenAt: string };
interface State { reads: ReadonlyMap<string, Read>; marks: Marks; last: LastRead | null; talks: ReadonlyMap<string, TalkRead>; videos: ReadonlyMap<string, VideoRead> }

const SETTLE_MS = 10_000;
const NONE: State = { reads: new Map(), marks: new Map(), last: null, talks: new Map(), videos: new Map() };
let state = NONE;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function noteRead(last: LastRead, read: boolean) {
  const before = state.reads.get(last.id);
  const reads = new Map(state.reads).set(last.id, { readAt: read ? last.at : (before?.readAt ?? null), position: last.position });
  set({ ...state, reads, last });
}

export function noteTalkRead(key: string, position: number, read: boolean, via: string) {
  const seenAt = new Date().toISOString();
  set({ ...state, talks: new Map(state.talks).set(key, { readAt: read ? seenAt : (state.talks.get(key)?.readAt ?? null), position, seenAt, via }) });
}

/** 返すのは、保存できなかったときに元へ戻す操作 (そのあとに別の記録が付いていたら何もしない) */
export function noteVideo(id: string, { readAt, position }: Pick<VideoMark, "readAt" | "position">): () => void {
  const before = state.videos.get(id);
  const mine = { readAt, position, seenAt: new Date().toISOString() };
  set({ ...state, videos: new Map(state.videos).set(id, mine) });
  return () => {
    if (state.videos.get(id) !== mine) return;
    const videos = new Map(state.videos);
    if (before) videos.set(id, before);
    else videos.delete(id);
    set({ ...state, videos });
  };
}

/** 印の `id` は、ブログと動画なら assetId、トークなら日 */
export function noteMark(id: string, viewpoint: string, done: boolean) {
  set({ ...state, marks: new Map(state.marks).set(id, { ...state.marks.get(id), [viewpoint]: done }) });
}

/** 読む画面を離れたとき。描き直しが届くまでは重ねておき、そのあと外す (残すと、ほかの画面で外した印が戻って見える) */
function settleMarks() {
  const sent = state.marks;
  window.setTimeout(() => state.marks === sent && set({ ...state, marks: NONE.marks }), SETTLE_MS);
}

let owed = false;
/** 印やクリップを保存した (印は、押したときに呼ぶ)。手元に残っているほかの画面が古くなったので、離れるときに描き直す */
export const oweRefresh = () => {
  owed = true;
};
/** 読む・見る画面。前後に動くと URL だけ替わるので、ここで描き直すと開いている 1 本が作り直される */
const READING = /^\/(look-back\/\w+\/read|watch\/\w+\/\w+|lives\/\w+\/watch)$/;
/**
 * 画面を離れるときに呼ぶ。送っている途中の保存が終わってから描き直す (先に描き直すと、印の無い一覧が届く)。
 * 行き先が読む画面なら、そこを離れるまで待つ (それまでは手元の分を重ねて見せる)
 */
export function payRefresh(refresh: () => void) {
  window.setTimeout(async () => {
    await writesDone();
    if (!owed || READING.test(window.location.pathname)) return;
    owed = false;
    settleMarks();
    refresh();
  });
}

function set(next: State) {
  state = next;
  for (const l of listeners) l();
}

export const useReads = (): State => useSyncExternalStore(subscribe, () => state, () => NONE);

/** 手元の分を重ねる。サーバーの方が新しければそのまま */
export function withReads(rows: BlogRow[], { reads, marks }: Pick<State, "reads" | "marks">): BlogRow[] {
  if (reads.size === 0 && marks.size === 0) return rows;
  return rows.map((saved) => {
    const mine = reads.get(saved.id);
    const r = marks.has(saved.id) ? { ...saved, done: withMarks(saved.done, marks.get(saved.id)!) } : saved;
    if (!mine) return r;
    return { ...r, position: mine.position, readAt: mine.readAt && mine.readAt > (r.readAt ?? "") ? mine.readAt : r.readAt };
  });
}

export function withTalkReads(rows: TalkDayRow[], who: string, { talks, marks }: Pick<State, "talks" | "marks">): TalkDayRow[] {
  if (talks.size === 0 && marks.size === 0) return rows;
  return rows.map((saved) => {
    const mine = talks.get(talkMarkKey(who, saved.day));
    const r = marks.has(saved.day) ? { ...saved, done: withMarks(saved.done, marks.get(saved.day)!) } : saved;
    if (!mine || mine.seenAt <= (r.seenAt ?? "")) return r;
    return { ...r, position: mine.position, seenAt: mine.seenAt, readAt: mine.readAt ?? r.readAt };
  });
}

export function withVideoReads(saved: Record<string, VideoMark>, { videos, marks }: Pick<State, "videos" | "marks">): Record<string, VideoMark> {
  if (videos.size === 0 && marks.size === 0) return saved;
  return Object.fromEntries(
    Object.entries(saved).map(([id, m]) => {
      const mine = videos.get(id);
      const r = marks.has(id) ? { ...m, done: withMarks(m.done, marks.get(id)!) } : m;
      return [id, mine && mine.seenAt > (r.seenAt ?? "") ? { ...r, ...mine } : r];
    })
  );
}

/** 印だけを重ねる (雑誌・ラジオ・Instagram) */
export const withDone = <R extends { key: string; done: Record<string, string> }>(rows: R[], marks: Marks): R[] =>
  marks.size === 0 ? rows : rows.map((r) => (marks.has(r.key) ? { ...r, done: withMarks(r.done, marks.get(r.key)!) } : r));

function withMarks(done: Record<string, string>, marks: Record<string, boolean>): Record<string, string> {
  const out = { ...done };
  for (const [viewpoint, on] of Object.entries(marks)) {
    if (!on) delete out[viewpoint];
    else out[viewpoint] ??= new Date().toISOString();
  }
  return out;
}
