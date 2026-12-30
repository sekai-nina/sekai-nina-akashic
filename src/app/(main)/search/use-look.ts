"use client";

import { useSyncExternalStore } from "react";
import { formatLook, LOOK_COOKIE, parseLook, sizeOf, type Look, type PhotoSize } from "./look";

const listeners = new Set<() => void>();
/** Cookie を書けない端末では、この読み込みの間だけ覚える */
let unsaved: Look | null = null;

function saved(): Look | null {
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${LOOK_COOKIE}=`));
  return parseLook(hit?.slice(LOOK_COOKIE.length + 1)) ?? unsaved;
}

const write = (look: Look) => void (document.cookie = `${LOOK_COOKIE}=${formatLook(look)}; path=/; max-age=31536000; SameSite=Lax`);

/** 一覧を選んだときは `size` を渡さない (前の大きさを残す) */
export function saveLook(view: Look["view"], size: PhotoSize = sizeOf(saved())): void {
  const look = { view, size };
  unsaved = look;
  write(look);
  for (const l of listeners) l();
}

/** Safari は画面の側で書いた Cookie を 7 日で消す。検索を開くたびに書き直して延ばす */
export function renewLook(): void {
  const look = saved();
  if (look) write(look);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/**
 * いまの写真の大きさ。`initial` はサーバーが Cookie から読んだ値 (最初の描画をそろえる)。
 * 「戻る」では Next が控えた前の画面が出るので、`initial` ではなく Cookie を見る
 */
export function usePhotoSize(initial: PhotoSize): PhotoSize {
  return useSyncExternalStore(subscribe, () => sizeOf(saved()), () => initial);
}
