"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { WatchNoteGroup, WatchNoteView } from "@/lib/domain/watch-notes";
import {
  studioAddWatchNoteAction,
  studioImportWatchNotesAction,
  studioRemoveWatchNoteAction,
  studioUpdateWatchNoteAction,
  studioWatchNotesAction,
} from "./actions";

/** 見返しメモの読み書き口 (画面の確認では差し替える) */
export interface WatchNoteActions {
  list: typeof studioWatchNotesAction;
  add: typeof studioAddWatchNoteAction;
  update: typeof studioUpdateWatchNoteAction;
  remove: typeof studioRemoveWatchNoteAction;
  importMarks: typeof studioImportWatchNotesAction;
}

const SERVER: WatchNoteActions = {
  list: studioWatchNotesAction,
  add: studioAddWatchNoteAction,
  update: studioUpdateWatchNoteAction,
  remove: studioRemoveWatchNoteAction,
  importMarks: studioImportWatchNotesAction,
};

/** 以前の「動画を見る」が端末に置いていた印のキー */
const legacyKey = (dossierId: string, assetId: string) => `studio-watch:${dossierId}:${assetId}`;

/**
 * 企画の見返しメモ (「動画を見る」と「メモ」のタブが同じ一覧を見る)。
 * 開いたときに 1 回読み、書いたら手元の一覧を直す (作業台は描き直さない)
 */
export function useWatchNotes(dossierId: string, opts: { enabled: boolean; editable: boolean; actions?: Partial<WatchNoteActions> }) {
  const actions = { ...SERVER, ...opts.actions };
  const ref = useRef(actions);
  ref.current = actions;
  const [groups, setGroups] = useState<WatchNoteGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loading = useRef(false);

  const reload = useCallback(async () => {
    loading.current = true;
    const res = await ref.current.list(dossierId).catch(() => ({ ok: false as const, error: "メモを読めませんでした" }));
    loading.current = false;
    if (res.ok) {
      setGroups(res.value);
      setError(null);
    } else setError(res.error);
  }, [dossierId]);

  useEffect(() => {
    if (opts.enabled && groups === null && !loading.current) void reload();
  }, [opts.enabled, groups, reload]);

  const put = (note: WatchNoteView, title: string) =>
    setGroups((prev) => {
      const list = prev ?? [];
      const without = list.map((g) => ({ ...g, notes: g.notes.filter((n) => n.id !== note.id) }));
      const at = without.findIndex((g) => g.assetId === note.assetId);
      const next = at >= 0 ? without : [...without, { assetId: note.assetId, title, notes: [] }];
      const i = at >= 0 ? at : next.length - 1;
      next[i] = { ...next[i], notes: [...next[i].notes, note].sort((a, b) => a.sec - b.sec) };
      return next.filter((g) => g.notes.length > 0);
    });

  async function add(asset: { assetId: string; title: string }, sec: number, note: string): Promise<boolean> {
    setBusy(true);
    const res = await ref.current.add(dossierId, { assetId: asset.assetId, sec, note }).catch(() => ({ ok: false as const, error: "メモを残せませんでした" }));
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    setError(null);
    put(res.value, asset.title);
    return true;
  }

  async function update(note: WatchNoteView, title: string, input: { sec?: number; note?: string }): Promise<boolean> {
    setBusy(true);
    const res = await ref.current.update(note.id, input).catch(() => ({ ok: false as const, error: "メモを直せませんでした" }));
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    setError(null);
    put(res.value, title);
    return true;
  }

  async function remove(note: WatchNoteView) {
    const res = await ref.current.remove(note.id).catch(() => ({ ok: false as const, error: "メモを消せませんでした" }));
    if (!res.ok) return setError(res.error);
    setGroups((prev) => (prev ?? []).map((g) => ({ ...g, notes: g.notes.filter((n) => n.id !== note.id) })).filter((g) => g.notes.length));
  }

  /**
   * 以前の「動画を見る」がこの端末に残した印を企画へ移す (移せたら端末から消す)。
   * 本人の端末で、その動画の「動画を見る」を開いたときだけ呼ぶ
   */
  const importLegacy = useCallback(
    async (assetId: string) => {
      if (!opts.editable) return;
      let marks: { sec: number; text: string }[] = [];
      try {
        const raw = localStorage.getItem(legacyKey(dossierId, assetId));
        if (!raw) return;
        const parsed = JSON.parse(raw) as { sec?: unknown; text?: unknown }[];
        marks = (Array.isArray(parsed) ? parsed : [])
          .filter((m) => typeof m?.sec === "number")
          .map((m) => ({ sec: m.sec as number, text: typeof m.text === "string" ? m.text : "" }));
      } catch {
        return;
      }
      if (!marks.length) {
        localStorage.removeItem(legacyKey(dossierId, assetId));
        return;
      }
      const res = await ref.current.importMarks(dossierId, assetId, marks).catch(() => null);
      if (!res?.ok) return;
      localStorage.removeItem(legacyKey(dossierId, assetId));
      if (res.value > 0) await reload();
    },
    [dossierId, opts.editable, reload]
  );

  const count = (groups ?? []).reduce((n, g) => n + g.notes.length, 0);
  return { groups, count, error, busy, add, update, remove, reload, importLegacy, setError };
}

export type WatchNotesStore = ReturnType<typeof useWatchNotes>;
