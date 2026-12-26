"use client";

import { useEffect, useRef } from "react";
import type { AssistAdapter } from "@/app/(main)/studio/[dossierId]/ai-assist";
import { useStudio, type StudioAssistNote } from "@/app/(main)/studio/studio-context";
import { proposalSpots, type ProposalMeta } from "@/lib/fitan/proposal";
import { fitanActions, useFitan } from "./store";

const SYNC_MS = 200;
const NO_NOTES: StudioAssistNote[] = [];
const ignore = () => {};

/**
 * 作業台の本文を、ふぃたんのペーンにつなぐ。本文と選んだ所を渡し、まだ決めていない案の場所をエディタに出す。
 * ペーンの側から本文が変わるのは、人が「本文に入れる」を押したときだけ
 */
export function useFitanStudio(input: { dossierId: string; articleId: string | null; adapter: AssistAdapter; body: string; busy: boolean; meta?: ProposalMeta | null }) {
  const { dossierId, articleId, body, busy, meta = null } = input;
  const studio = useStudio();
  const title = studio?.title ?? "";
  const notes = studio?.assistNotes ?? NO_NOTES;
  const setNotes = studio?.setAssistNotes ?? ignore;
  const latest = useRef(input.adapter);
  latest.current = input.adapter;
  const get = useRef(() => latest.current).current;
  const { proposals } = useFitan();

  useEffect(() => {
    fitanActions.linkStudio({ dossierId, title, articleId, body: get().getBody(), busy: false, selection: null, notes: NO_NOTES, setNotes, meta: null, adapter: get });
    return () => fitanActions.unlinkStudio(get);
  }, [dossierId, title, articleId, get, setNotes]);

  // 1 文字ごとにペーンを描き直さない
  useEffect(() => {
    const t = setTimeout(() => fitanActions.updateStudio(get, { body, busy }), SYNC_MS);
    return () => clearTimeout(t);
  }, [body, busy, get]);

  useEffect(() => fitanActions.updateStudio(get, { notes, meta }), [dossierId, title, articleId, setNotes, notes, meta, get]);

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
      get().mark?.(proposalSpots(get().getBody(), proposals));
    }, SYNC_MS);
    return () => clearTimeout(t);
  }, [body, proposals, get]);
}
