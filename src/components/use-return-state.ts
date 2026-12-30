"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { keepState, returnedState } from "@/lib/scroll-memory";

/** `useState` と同じ。ただし、開いた 1 件から `path` の画面へ戻ってきたときは、離れる前の値から始める */
export function useReturnState<T>(path: string, name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const key = `${path}:${name}`;
  const [value, setValue] = useState<T>(() => {
    const kept = returnedState<T>(path, key);
    return kept === undefined ? initial : kept; // null も離れる前の値
  });
  useEffect(() => {
    keepState(key, value);
    // 離れた時刻から期限を数える。同じ画面の値が、別々に期限切れになって食い違わないように
    return () => keepState(key, value);
  }, [key, value]);
  return [value, setValue];
}
