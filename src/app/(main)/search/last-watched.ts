"use client";

import { useSyncExternalStore } from "react";

/** 前に開いた番組の回。この端末の中 (localStorage) にだけ、アセットの番号を新しい順に残す */
const KEY = "akashic:last-watched";
const MAX = 3;

const NONE: string[] = [];
const listeners = new Set<() => void>();
let cached: { raw: string | null; value: string[] } = { raw: null, value: NONE };

function read(): string[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
  } catch {
    return NONE;
  }
  if (raw === cached.raw) return cached.value;
  let value = NONE;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) value = parsed.filter((id): id is string => typeof id === "string").slice(0, MAX);
  } catch {
    // 壊れた値は「無し」
  }
  cached = { raw, value };
  return value;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function rememberWatched(assetId: string) {
  const next = [assetId, ...read().filter((id) => id !== assetId)].slice(0, MAX);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // プライベートブラウズなどで書けなくても再生はできる
    return;
  }
  for (const l of listeners) l();
}

/** サーバー描画では空 */
export function useLastWatched(): string[] {
  return useSyncExternalStore(subscribe, read, () => NONE);
}
