"use client";

import { useSyncExternalStore } from "react";

/**
 * 前に開いた動画。この端末の中 (localStorage) にだけ、アセットの番号と YouTube を止めた所を新しい順に残す。
 * 検索の画面にあった頃 (2026-12) は番号だけの配列だった。その形もそのまま読む
 */
const KEY = "akashic:last-watched";
const MAX = 30;

export interface Watched {
  id: string;
  /** 止めた所 (秒)。分からない・最後まで見たものは 0 */
  at: number;
  /** 控えた時刻 (ミリ秒)。ほかの端末の記録と、どちらが新しいかを比べる。前の形には無いので 0 */
  t: number;
}

const NONE: Watched[] = [];
const listeners = new Set<() => void>();
let cached: { raw: string | null; value: Watched[] } = { raw: null, value: NONE };

export function parseWatched(raw: string | null): Watched[] {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    return NONE; // 壊れた値は「無し」
  }
  if (!Array.isArray(parsed)) return NONE;
  return parsed
    .flatMap((e: unknown): Watched[] => {
      if (typeof e === "string") return [{ id: e, at: 0, t: 0 }];
      const { id, at, t } = (e ?? {}) as Partial<Watched>;
      return typeof id === "string" ? [{ id, at: typeof at === "number" && at > 0 ? at : 0, t: typeof t === "number" && t > 0 ? t : 0 }] : [];
    })
    .slice(0, MAX);
}

function read(): Watched[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
  } catch {
    return NONE;
  }
  if (raw !== cached.raw) cached = { raw, value: parseWatched(raw) };
  return cached.value;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** 開いた・ここまで見た。`at` を省くと、前に止めた所を残す */
export function rememberWatched(id: string, at = watchedAt(id)) {
  const next = [{ id, at: Math.floor(at), t: Date.now() }, ...read().filter((e) => e.id !== id)].slice(0, MAX);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // プライベートブラウズなどで書けなくても再生はできる
    return;
  }
  for (const l of listeners) l();
}

export const lastWatchedOf = (id: string): Watched | undefined => read().find((e) => e.id === id);
const watchedAt = (id: string): number => lastWatchedOf(id)?.at ?? 0;

/** サーバー描画では空 */
export function useLastWatched(): Watched[] {
  return useSyncExternalStore(subscribe, read, () => NONE);
}
