"use client";

import { useSyncExternalStore } from "react";
import type { BlogRow } from "@/lib/look-back/blogs";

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
interface State { reads: ReadonlyMap<string, Read>; marks: Marks; last: LastRead | null }

const SETTLE_MS = 10_000;
const NONE: State = { reads: new Map(), marks: new Map(), last: null };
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

export function noteMark(id: string, viewpoint: string, done: boolean) {
  set({ ...state, marks: new Map(state.marks).set(id, { ...state.marks.get(id), [viewpoint]: done }) });
}

/** 読む画面を離れたとき。描き直しが届くまでは重ねておき、そのあと外す (残すと、ほかの画面で外した印が戻って見える) */
export function settleMarks() {
  const sent = state.marks;
  window.setTimeout(() => state.marks === sent && set({ ...state, marks: NONE.marks }), SETTLE_MS);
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

function withMarks(done: Record<string, string>, marks: Record<string, boolean>): Record<string, string> {
  const out = { ...done };
  for (const [viewpoint, on] of Object.entries(marks)) {
    if (!on) delete out[viewpoint];
    else out[viewpoint] ??= new Date().toISOString();
  }
  return out;
}
