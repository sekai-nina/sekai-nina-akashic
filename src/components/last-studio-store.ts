"use client";

import { useSyncExternalStore } from "react";

/**
 * 最後に開いた記事の作業台 (`/studio/[dossierId]`)。検索結果・アセット詳細の「作業台に送る」の宛先。
 * localStorage に残し、同じ端末の別タブにも `storage` イベントで追従する
 */

export interface LastStudio {
  dossierId: string;
  title: string;
  /** 企画に記事が複数あるときに開いていた記事 */
  articleId: string | null;
}

const KEY = "akashic:last-studio";
const listeners = new Set<() => void>();
let cached: { raw: string | null; value: LastStudio | null } = { raw: null, value: null };

function read(): LastStudio | null {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
  if (raw === cached.raw) return cached.value;
  let value: LastStudio | null = null;
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (typeof parsed?.dossierId === "string" && typeof parsed?.title === "string") {
      value = {
        dossierId: parsed.dossierId,
        title: parsed.title,
        articleId: typeof parsed.articleId === "string" ? parsed.articleId : null,
      };
    }
  } catch {
    // 壊れた値は「無し」
  }
  cached = { raw, value };
  return value;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function rememberStudio(studio: LastStudio) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(studio));
  } catch {
    return;
  }
  for (const l of listeners) l();
}

export function studioHref(studio: Pick<LastStudio, "dossierId" | "articleId">) {
  return `/studio/${studio.dossierId}${studio.articleId ? `?article=${studio.articleId}` : ""}`;
}

/** サーバー描画では null (送り先を出さない) */
export function useLastStudio(): LastStudio | null {
  return useSyncExternalStore(subscribe, read, () => null);
}
