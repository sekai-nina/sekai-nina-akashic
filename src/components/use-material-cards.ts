"use client";

import { useEffect, useRef, useState } from "react";
import { materialCardsAction } from "@/lib/actions";
import { CARDS_PER_REQUEST, type MaterialCard } from "@/lib/material/preview";

/**
 * 一覧のカードの中身を、出たあとにまとめて引く (`materialRef` の並び)。一度引いたものは引き直さない。
 * 引けなくても一覧はそのまま使える (中身が出ないだけ)
 */
export function useMaterialCards(refs: string[], load = materialCardsAction): Record<string, MaterialCard> {
  const [cards, setCards] = useState<Record<string, MaterialCard>>({});
  const asked = useRef(new Set<string>());
  const key = [...new Set(refs)].join(",");
  useEffect(() => {
    const missing = key.split(",").filter((r) => r && !asked.current.has(r));
    if (missing.length === 0) return;
    missing.forEach((r) => asked.current.add(r));
    void (async () => {
      for (let i = 0; i < missing.length; i += CARDS_PER_REQUEST) {
        const batch = missing.slice(i, i + CARDS_PER_REQUEST);
        try {
          const got = await load(batch);
          setCards((c) => ({ ...c, ...got }));
        } catch {
          // 次に一覧が変わったときに、もう一度頼めるように戻す
          batch.forEach((r) => asked.current.delete(r));
        }
      }
    })();
  }, [key, load]);
  return cards;
}
