import type { AssetKind } from "@prisma/client";

/**
 * 検索の結果の見え方。一覧 (文の並び) と、写真の並びの小・中・大。
 * 選んだものは Cookie に残す。サーバーが描くときに読めるので、開いた瞬間に別の大きさが見えない
 */
export type PhotoSize = "s" | "m" | "l";
/** 一覧を選んでいる間も、写真の大きさは覚えておく */
export interface Look {
  view: "list" | "gallery";
  size: PhotoSize;
}

export const LOOK_COOKIE = "akashic-search-look";
export const DEFAULT_SIZE: PhotoSize = "m";

/** Cookie の値は `gallery-s` / `list-m` の形 */
export function parseLook(raw: string | undefined): Look | null {
  const m = raw?.match(/^(list|gallery)-([sml])$/);
  return m ? { view: m[1] as Look["view"], size: m[2] as PhotoSize } : null;
}
export const formatLook = (look: Look): string => `${look.view}-${look.size}`;

export const sizeOf = (look: Look | null): PhotoSize => look?.size ?? DEFAULT_SIZE;

/** 写真の並びに出せる種別 */
export const VISUAL_KINDS: AssetKind[] = ["image", "video"];

/**
 * 一覧で出すか、写真で出すか。URL の指定がいちばん強い。
 * 写真の並びは画像と動画しか出さないので、文や音声を探しているときは、前に写真を選んでいても一覧にする
 */
export function resolveView({ view, kinds, target, remembered }: { view?: string; kinds: AssetKind[]; target?: string; remembered: Look | null }): "list" | "gallery" {
  if (view === "list" || view === "gallery") return view;
  if (target === "texts" || kinds.some((k) => !VISUAL_KINDS.includes(k))) return "list";
  if (remembered) return remembered.view;
  return kinds.length > 0 ? "gallery" : "list";
}

const GALLERY_THUMB = /\/thumbnails\/([^/]+)\/gallery\.webp$/;

/** 横 640px のサムネイルの隣にある、横 200px のもの (`src/lib/thumbnails/index.ts`)。無い種類の画像は null */
export function smallThumb(url: string): string | null {
  return GALLERY_THUMB.test(url) ? url.replace(/gallery\.webp$/, "list.webp") : null;
}
