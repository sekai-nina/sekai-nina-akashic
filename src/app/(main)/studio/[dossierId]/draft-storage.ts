import type { ArticleTemplate } from "@prisma/client";
import type { ArticlePreview } from "@/lib/meetgreet/types";
import type { ExtraSourceInput, UnsavedTemplateSource } from "@/lib/article-workflow/extra-sources";

/** 記事がまだ無いときの本文の控え (端末の localStorage。企画ごとに 1 つ)。`studio-draft.tsx` が書く */
export type SavedDraft = {
  v: 2;
  preview: ArticlePreview;
  body: string;
  /** AI が書いた本文か (保存で「AI 書きたて（未確認）」にするかを決める) */
  fromAi: boolean;
  /** ひとことが「AI に書き直してもらう」の案のまま (人が確かめるまで未確認) */
  hitokotoFromAi?: boolean;
  /** 作る前に足した出典 (テンプレートの出典の続きの番号) */
  extras: ExtraSourceInput[];
  /** 出典を読んだときの種類。いまの種類と違えば読み直す (前の控えには無い) */
  template?: ArticleTemplate;
  /** 記事のエディタに入れた文 (`KeptDraft`)。記事の保存が済むまで控えは消さない */
  inserted?: string;
  /** 「入れない」にした場所のカード (場所の名前) */
  skipCards?: string[];
  /** false = 出典をまだ読み込めていない (種類を選ぶ前・読み込みの失敗)。保存は読み込んでから */
  sourcesLoaded?: false;
};

export const draftKey = (dossierId: string) => `studio-draft:${dossierId}`;

/** 端末に控えた本文。前の形 (v1: 記事を作る前の「下書き」) も読む */
export function readDraft(dossierId: string): SavedDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(dossierId));
    if (!raw) return null;
    const saved = JSON.parse(raw) as Omit<Partial<SavedDraft>, "v"> & { v?: number; skeleton?: boolean };
    if (!saved?.preview || typeof saved.body !== "string") return null;
    if (saved.v === 1) return { v: 2, preview: saved.preview, body: saved.body, fromAi: saved.skeleton === false, extras: [] };
    if (saved.v === 2) {
      const v2 = saved as SavedDraft;
      return { ...v2, extras: Array.isArray(v2.extras) ? v2.extras : [], ...(v2.sourcesLoaded === false ? { sourcesLoaded: false as const } : {}) };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 記事を作っている間の企画。保存が済むと画面が先に記事のエディタへ替わることがあり、
 * 消す前の控えを「前に書いていた本文」と出さないために見る
 */
export const creatingArticles = new Set<string>();

/** 記事のエディタに入れたことを覚える。本文の保存はまだなので、控えは残す */
export function markInserted(dossierId: string, draft: SavedDraft, text: string) {
  try {
    localStorage.setItem(draftKey(dossierId), JSON.stringify({ ...draft, inserted: text }));
  } catch {
    // 印を付けられなければ、次に開いたときにもう一度出る
  }
}

/** 前に入れた文が、本文に入っているか (直していても、どれかの行が残っていればよい) */
export const isInserted = (draft: SavedDraft, body: string) =>
  !!draft.inserted?.split("\n").some((l) => l.trim().length > 3 && body.includes(l.trim()));

export function removeDraft(dossierId: string) {
  try {
    localStorage.removeItem(draftKey(dossierId));
  } catch {
    // 消せなくても作業は続けられる
  }
}

export const templateSources = (p: ArticlePreview): UnsavedTemplateSource[] =>
  p.newSources.map((s) => ({ sourceNo: s.sourceNo, assetId: s.assetId, label: s.label, url: s.url }));
