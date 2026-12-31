"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { write } from "@/lib/look-back/write";

/** この画面を開いてから選んだ観点。ほかの画面へ移っても同じものを出す (undefined = まだ選んでいない) */
let chosen: string | null | undefined;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
function set(next: typeof chosen) {
  chosen = next;
  for (const l of listeners) l();
}

/** 今の観点。選んだらすぐ画面に出し、次に開いたときのために覚える (覚えられなくても、開いている間は選んだまま) */
export function useViewpoint(saved: string | null) {
  const mine = useSyncExternalStore(subscribe, () => chosen, () => undefined);
  // 開いたままサーバーの値が変わったら (観点を足したとき)、そちらが新しい
  const before = useRef(saved);
  useEffect(() => {
    if (before.current === saved) return;
    before.current = saved;
    set(undefined);
  }, [saved]);
  const choose = (next: string | null) => {
    set(next);
    void write({ kind: "viewpoint", id: next });
  };
  return { id: mine === undefined ? saved : mine, choose };
}
export type UseViewpoint = ReturnType<typeof useViewpoint>;
