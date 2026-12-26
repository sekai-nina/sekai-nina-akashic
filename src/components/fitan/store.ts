"use client";

import { useSyncExternalStore } from "react";
import { MAX_SELECTED } from "@/lib/fitan/limits";

/**
 * ペーンと、各画面の「選ぶ印」が共有する状態。ペーンはレイアウトに 1 つだけあるので、モジュールに 1 つ持つ。
 * ペーンを出していない人 (使えない人) の画面では、開いた状態にならないので選ぶ印も出ない
 */
interface State {
  open: boolean;
  /** 選んだ素材 (選んだ順) */
  selected: readonly string[];
}

let state: State = { open: false, selected: [] };
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const SERVER: State = { open: false, selected: [] };

export function useFitan(): State {
  return useSyncExternalStore(subscribe, () => state, () => SERVER);
}

export const fitanActions = {
  setOpen(open: boolean) {
    if (state.open !== open) set({ open });
  },
  toggle(id: string) {
    const has = state.selected.includes(id);
    if (!has && state.selected.length >= MAX_SELECTED) return;
    set({ selected: has ? state.selected.filter((x) => x !== id) : [...state.selected, id] });
  },
  select(ids: string[]) {
    set({ selected: ids });
  },
};
