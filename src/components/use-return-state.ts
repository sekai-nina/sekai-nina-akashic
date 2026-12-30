"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { keepState, returnedState, stateOwner } from "@/lib/scroll-memory";

/** `useState` と同じ。ただし、開いた 1 件から `path` の画面へ戻ってきたときは、離れる前の値から始める */
export function useReturnState<T>(path: string, name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    const kept = returnedState<T>(path, name);
    return kept === undefined ? initial : kept; // null も離れる前の値
  });
  const [owner] = useState(stateOwner);
  // 画面が残ったまま条件だけ変わったときも、新しい URL の側に控える
  const shown = `${usePathname()}?${useSearchParams()}`;
  useEffect(() => {
    // 外れるときには、もう次の画面の URL になっている
    const url = location.pathname + location.search;
    keepState(url, name, value, owner);
    // 離れた時刻から期限を数える。同じ画面の値が、別々に期限切れになって食い違わないように
    return () => keepState(url, name, value, owner);
  }, [name, value, owner, shown]);
  return [value, setValue];
}
