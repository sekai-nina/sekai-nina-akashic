"use client";

import { useEffect, useRef } from "react";
import type { AssistAdapter } from "@/app/(main)/studio/[dossierId]/ai-assist";
import { circled, proposalSpots } from "@/lib/fitan/proposal";
import { fitanActions, useFitan } from "./store";

const SYNC_MS = 200;

/**
 * 作業台の本文を、ふぃたんのペーンにつなぐ。本文と選んだ所を渡し、まだ決めていない案の場所をエディタに出す。
 * ペーンの側から本文が変わるのは、人が「本文に入れる」を押したときだけ
 */
export function useFitanStudio(input: { dossierId: string; articleId: string | null; adapter: AssistAdapter; body: string; busy: boolean }) {
  const { dossierId, articleId, body, busy } = input;
  const latest = useRef(input.adapter);
  latest.current = input.adapter;
  const get = useRef(() => latest.current).current;
  const { proposals } = useFitan();

  useEffect(() => {
    fitanActions.linkStudio({ dossierId, articleId, body: get().getBody(), busy: false, selection: null, adapter: get });
    return () => fitanActions.unlinkStudio(get);
  }, [dossierId, articleId, get]);

  // 1 文字ごとにペーンを描き直さない
  useEffect(() => {
    const t = setTimeout(() => fitanActions.updateStudio(get, { body, busy }), SYNC_MS);
    return () => clearTimeout(t);
  }, [body, busy, get]);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    let last = "";
    const read = () => {
      const { from, to } = get().getSelection();
      const key = from === to ? "" : `${from}-${to}`;
      if (key === last) return;
      last = key;
      fitanActions.updateStudio(get, { selection: key ? { from, to } : null });
    };
    const later = () => {
      clearTimeout(t);
      t = setTimeout(read, SYNC_MS);
    };
    document.addEventListener("selectionchange", later);
    return () => {
      clearTimeout(t);
      document.removeEventListener("selectionchange", later);
    };
  }, [get]);

  useEffect(() => {
    const t = setTimeout(() => {
      const spots = proposalSpots(get().getBody(), proposals);
      get().mark?.(spots.map((s) => ({ from: s.from, to: s.to, label: `${circled(s.n)} ${s.kind === "replace" ? "書き直しの案" : "ここに足す案"}`, kind: s.kind })));
    }, SYNC_MS);
    return () => clearTimeout(t);
  }, [body, proposals, get]);
}
