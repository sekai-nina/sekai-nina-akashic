"use client";

import { useSyncExternalStore } from "react";
import { MAX_SELECTED } from "@/lib/fitan/limits";
import type { Proposal, ProposalMeta } from "@/lib/fitan/proposal";
import type { BudgetView } from "@/lib/fitan/types";
import type { StudioAssistNote } from "@/app/(main)/studio/studio-context";
import type { AssistAdapter } from "@/app/(main)/studio/[dossierId]/ai-assist";

/**
 * ペーンと、各画面が共有する状態。ペーンはレイアウトに 1 つだけあるので、モジュールに 1 つ持つ。
 * ペーンを出していない人 (使えない人) の画面では、開いた状態にならないので選ぶ印も出ない
 */
interface State {
  open: boolean;
  /** 選んだ素材 (選んだ順) */
  selected: readonly string[];
  /** クリップの画面で選んだクリップ */
  clips: readonly string[];
  /** 今日の発見の画面で開いているブログ (アセットの ID) */
  discoveryBlog: string | null;
  /** いま開いている作業台の本文 (`useFitanStudio` が写す) */
  studio: StudioLink | null;
  /** まだ決めていない案。エディタに場所を出す */
  proposals: readonly Proposal[];
  /** 画面のボタンから入れてほしい頼み。入力欄に入ったら null に戻る */
  compose: string | null;
  /** 今月の残り。ペーンを開くまでは null */
  budget: BudgetView | null;
}

export interface StudioLink {
  dossierId: string;
  /** 企画の名前 */
  title: string;
  /** null = 記事がまだ無い */
  articleId: string | null;
  /** 本文。少し遅れて写す (入れるときは adapter から読み直す) */
  body: string;
  /** 保存中・AI の差し込み中 */
  busy: boolean;
  selection: { from: number; to: number } | null;
  /** 「メモ」タブで選んだ見返しメモ */
  notes: readonly StudioAssistNote[];
  setNotes(notes: StudioAssistNote[]): void;
  /** 記事を作るときに付けるタグ・時期 (記事がまだ無いときだけ) */
  meta: ProposalMeta | null;
  adapter(): AssistAdapter;
}

const EMPTY: State = { open: false, selected: [], clips: [], discoveryBlog: null, studio: null, proposals: [], compose: null, budget: null };
let state: State = EMPTY;
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function useFitan(): State {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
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
  selectClips(ids: string[]) {
    if (state.clips.length || ids.length) set({ clips: ids });
  },
  openDiscoveryBlog(id: string | null) {
    if (state.discoveryBlog !== id) set({ discoveryBlog: id });
  },
  linkStudio(studio: StudioLink) {
    set({ studio });
  },
  /** 後から開いた作業台を消さないよう、自分のときだけ外す */
  unlinkStudio(adapter: StudioLink["adapter"]) {
    if (state.studio?.adapter === adapter) set({ studio: null });
  },
  updateStudio(adapter: StudioLink["adapter"], next: Partial<Pick<StudioLink, "body" | "busy" | "selection" | "notes" | "meta">>) {
    if (state.studio?.adapter === adapter) set({ studio: { ...state.studio, ...next } });
  },
  /** ペーンを開いて、頼みを入力欄に入れる (送るのは人)。null は入れ終わった印 */
  compose(text: string | null) {
    if (text !== null || state.compose !== null) set({ compose: text });
  },
  setBudget(budget: BudgetView | null) {
    if (state.budget !== budget) set({ budget });
  },
  setProposals(proposals: readonly Proposal[]) {
    if (state.proposals.length || proposals.length) set({ proposals });
  },
};
