/**
 * スライドショーの動画・音声の要素を使い回す置き場 (画面の外の、ただの DOM 要素)。
 *
 * - 要素は動画 3 つ・音声 2 つで固定し、src だけ差し替える。今のもの・消えていく前のもの・次に流すもの (先読み) で足りる。
 *   何時間流しても要素もバッファも増えない
 * - iOS は、利用者の操作の中で一度触った要素でないと音付きで再生させない。開くボタンを押したときに
 *   `unlockSlideshowMedia()` で全部の要素を触っておけば、後から src を替えても音付きで流せる
 * - 使い終わった要素は src を外して load() し、読み込んだ分を手放す
 */
import type { GalleryItem } from "./gallery-types";

type Kind = "video" | "audio";

interface Slot {
  el: HTMLMediaElement;
  itemId: string | null;
  usedAt: number;
}

const SLOT_COUNT: Record<Kind, number> = { video: 3, audio: 2 };

let pool: Record<Kind, Slot[]> | null = null;
let clock = 0;

function create(kind: Kind): HTMLMediaElement {
  const el = document.createElement(kind);
  el.preload = "auto";
  if (el instanceof HTMLVideoElement) {
    el.playsInline = true;
    el.setAttribute("playsinline", "");
    el.disablePictureInPicture = true;
    el.className = "max-w-full max-h-full w-full h-full object-contain pointer-events-none";
  }
  return el;
}

function getPool(): Record<Kind, Slot[]> {
  if (!pool) {
    pool = { video: [], audio: [] };
    for (const kind of ["video", "audio"] as const) {
      for (let i = 0; i < SLOT_COUNT[kind]; i++) pool[kind].push({ el: create(kind), itemId: null, usedAt: 0 });
    }
  }
  return pool;
}

/** 開くボタンの onClick など、利用者の操作の中で呼ぶ (iOS で音付きの再生を許してもらう) */
export function unlockSlideshowMedia(): void {
  const p = getPool();
  for (const slot of [...p.video, ...p.audio]) {
    if (slot.el.dataset.unlocked) continue;
    slot.el.dataset.unlocked = "1";
    try {
      slot.el.load();
    } catch {
      // 触れなくても、再生のときに消音へ落とす
    }
  }
}

function mediaKind(item: GalleryItem): Kind | null {
  if (item.kind === "video") return "video";
  if (item.kind === "audio") return "audio";
  return null;
}

/**
 * item を流す要素。無ければ、keep (今・消えていく前のもの) に使っていない要素のうち一番古いものに src を入れる
 */
export function mediaFor(item: GalleryItem, keep: ReadonlySet<string>): HTMLMediaElement | null {
  const kind = mediaKind(item);
  if (!kind || !item.playbackUrl) return null;
  const slots = getPool()[kind];
  let slot = slots.find((s) => s.itemId === item.id);
  if (!slot) {
    const free = slots
      .filter((s) => !s.itemId || !keep.has(s.itemId))
      .sort((a, b) => a.usedAt - b.usedAt)[0];
    if (!free) return null;
    release(free);
    free.itemId = item.id;
    free.el.src = item.playbackUrl;
    free.el.load();
    slot = free;
  }
  slot.usedAt = ++clock;
  return slot.el;
}

/** 読み込み済みの要素 (先読みしていなければ null) */
export function loadedMedia(itemId: string): HTMLMediaElement | null {
  const p = getPool();
  return [...p.video, ...p.audio].find((s) => s.itemId === itemId)?.el ?? null;
}

function release(slot: Slot) {
  const el = slot.el;
  el.pause();
  el.muted = false;
  if (el.getAttribute("src")) {
    el.removeAttribute("src");
    el.load();
  }
  el.remove();
  slot.itemId = null;
}

/** keep に入っていない要素を止めて手放す */
export function releaseMediaExcept(keep: ReadonlySet<string>): void {
  const p = getPool();
  for (const slot of [...p.video, ...p.audio]) {
    if (slot.itemId && !keep.has(slot.itemId)) release(slot);
  }
}

/** 閉じたとき。要素は残す (iOS の許可を次に開いたときも使う) */
export function releaseAllMedia(): void {
  releaseMediaExcept(new Set());
}

/**
 * 最初の 1 コマが出せるまで待つ (切り替えで黒い画面を見せない)。時間内に来なければ false
 */
export function waitMediaReady(el: HTMLMediaElement, timeoutMs: number): Promise<boolean> {
  if (el.readyState >= 2) return Promise.resolve(true);
  if (el.error) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      el.removeEventListener("loadeddata", onReady);
      el.removeEventListener("canplay", onReady);
      el.removeEventListener("error", onError);
      resolve(ok);
    };
    const onReady = () => done(true);
    const onError = () => done(false);
    const timer = setTimeout(() => done(el.readyState >= 2), timeoutMs);
    el.addEventListener("loadeddata", onReady);
    el.addEventListener("canplay", onReady);
    el.addEventListener("error", onError);
  });
}

/** 画像を読み込んで描ける状態にする。時間内に来なければ false */
export function preloadImage(url: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    img.onerror = () => done(false);
    img.src = url;
    img.decode().then(
      () => done(true),
      // decode() に対応しない・失敗しても、読めていれば描ける
      () => (img.complete && img.naturalWidth > 0 ? done(true) : img.addEventListener("load", () => done(true), { once: true }))
    );
  });
}
