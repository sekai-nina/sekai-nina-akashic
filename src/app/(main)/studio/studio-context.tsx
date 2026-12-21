"use client";

import { createContext, useContext, type RefObject } from "react";
import type { SectionSpec } from "@/lib/articles/section-insert";

/**
 * 作業台 (`/studio/[dossierId]`) の 3 枚 (素材 / 本文 / 出典・AI) が共有する状態。
 *
 * 本文の状態はエディタ (`ArticleEditor`) が持ち、ここへ写す。素材・AI の欄はそれを読んで
 * 「未保存なら押せない」を決め、`apiRef` 越しにエディタへ挿入・差し込みを頼む。
 */

export type StudioPane = "materials" | "body" | "side";

export interface StudioEditorState {
  body: string;
  /** 未保存の変更がある */
  changed: boolean;
  saving: boolean;
  /** AI の組み込みを差し込み中 */
  merging: boolean;
  /** 未反映の出典に付けた番号 (保存前)。sourceId → 番号 */
  numbered: Record<string, number>;
}

export interface StudioMergeInput {
  body: string;
  digest: string;
  /** 案で新しく振った出典の番号 (まだ DB に無い。エディタで赤くしない) */
  newSourceNos: number[];
}

export interface StudioEditorApi {
  insertAtCursor(text: string): void;
  /** 本文の今の選択範囲 (空なら from === to)。「AI に頼む」が整える部分を取る */
  getSelection(): { from: number; to: number; text: string };
  /** 本文の from〜to を置き換える (「AI に頼む」の案を入れる)。差し込み中は false */
  replaceRange(from: number, to: number, text: string): boolean;
  /** 番号の無い未反映の出典に番号を付け、本文に ^[n] が無ければカーソル位置に入れる */
  numberSource(sourceId: string): void;
  /** 出典の番号を返す (番号の無い未反映の出典なら次の空き番号を付ける)。本文には入れない */
  sourceNoFor(sourceId: string): number;
  /** 本文の決まった章の末尾に 1 かたまりを入れる (章が無ければ作る)。`section-insert.ts` */
  insertInSection(spec: SectionSpec, block: string): void;
  /** 本文を書き換える (レポの ★ など)。差し込み中・変わらないときは false */
  transformBody(fn: (body: string) => string | null): boolean;
  /** AI の案をエディタに入れる。未保存の変更があれば入れずに false */
  startMerge(input: StudioMergeInput): boolean;
  cancelMerge(): void;
}

export interface StudioContextValue {
  editor: StudioEditorState | null;
  setEditor(state: StudioEditorState | null): void;
  apiRef: RefObject<StudioEditorApi | null>;
  /** スマホで表示する 1 枚を切り替える (PC では何もしない) */
  showPane(pane: StudioPane): void;
  /**
   * いま注目している脚注番号。本文のカーソルが ^[n] の上にあるとき・プレビューの [n] を押したとき・
   * 素材の ^[n] を押したときに変わり、素材のカードと出典の行が光る
   */
  activeNo: number | null;
  setActiveNo(no: number | null): void;
  /** 素材の欄で動画を見返している (PC では素材の欄を広げる。幅は見返す用に別に覚える) */
  setWatching(watching: boolean): void;
  /** スマホで、欄を切り替えたことを短く知らせる (PC では出さない) */
  notify(message: string): void;
  /** 「メモ」タブで選び、「AI に頼む」に渡す見返しメモ */
  assistNotes: StudioAssistNote[];
  setAssistNotes(notes: StudioAssistNote[]): void;
}

/** 「AI に頼む」に渡す見返しメモ (中身はサーバーが前後の字幕とあわせて組む) */
export interface StudioAssistNote {
  id: string;
  /** チップの表示 (動画の題（12:34）) */
  label: string;
}

export const StudioContext = createContext<StudioContextValue | null>(null);

export function useStudio(): StudioContextValue | null {
  return useContext(StudioContext);
}
