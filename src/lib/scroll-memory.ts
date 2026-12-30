/**
 * 見ていた位置の控えと、「戻ってきた」の判定 (`src/components/scroll-keeper.tsx`・docs/scroll-return.md)。
 *
 * スクロールしているのは window ではなくレイアウトの `<main>` なので、ブラウザも Next も位置を戻さない。
 */
export interface ScrollSpot {
  top: number;
  /** 目印にした件と、画面の上からの距離。上に件が増えたり画像の高さが変わったりしても、同じ件に合わせる */
  anchor?: { key: string; index: number; offset: number };
}

const KEY = "akashic:scroll";
/** 覚えておく画面の数 */
const MAX = 50;
let memory: [string, ScrollSpot][] | null = null;

function all(): [string, ScrollSpot][] {
  if (memory) return memory;
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    memory = Array.isArray(saved) ? saved : [];
  } catch {
    memory = [];
  }
  return memory;
}

export function saveSpot(url: string, spot: ScrollSpot): void {
  memory = [...all().filter(([u]) => u !== url), [url, spot] as [string, ScrollSpot]].slice(-MAX);
  try {
    sessionStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    // 書けなければ、この読み込みの間だけ覚える
  }
}

export const readSpot = (url: string): ScrollSpot | null => all().find(([u]) => u === url)?.[1] ?? null;

/** 戻っていく先 (path + query)。ほかの所へ移ると消える */
let returning: string | null = null;
function normalize(href: string): string {
  const u = new URL(href, location.href);
  return u.pathname + u.search;
}
export const markReturn = (href: string): void => void (returning = normalize(href));
export const returningTo = (): string | null => returning;
export const clearReturn = (): void => void (returning = null);
/** ボタンなどから別の所へ移った。戻っていく先と同じ所なら、`markReturn` のあとの移動なので残す */
export const movedTo = (href: string): void => {
  if (returning !== normalize(href)) clearReturn();
};

/**
 * 戻ったときに使い回す、画面の中だけの状態 (絞り込み・続きを読んだ一覧)。再読み込みで消える。
 * 条件ごとに別の画面なので、URL (path + query) で分ける
 */
const states = new Map<string, { at: number; value: unknown }>();
/** これより前の一覧は古いので使わない */
const STATE_TTL_MS = 30 * 60 * 1000;
/** ログアウトで進む。前の人の画面が、外れるときに控え直すのを断る */
let owner = 0;
export const stateOwner = (): number => owner;

const stateKey = (url: string, name: string) => `${name} ${url}`;
const fresh = (at: number) => Date.now() - at < STATE_TTL_MS;

export function keepState(url: string, name: string, value: unknown, from = owner): void {
  if (from !== owner) return;
  for (const [key, kept] of states) if (!fresh(kept.at)) states.delete(key);
  states.set(stateKey(url, name), { at: Date.now(), value });
}

/** その画面へ「戻ってきた」ときだけ、離れる前の状態を返す。メニューから開き直したときは undefined */
export function returnedState<T>(path: string, name: string): T | undefined {
  if (returning?.split("?")[0] !== path) return undefined;
  const kept = states.get(stateKey(returning, name));
  return kept && fresh(kept.at) ? (kept.value as T) : undefined;
}

/** ログアウトしたら全部忘れる。次の人に、前の人が見ていた一覧を出さない */
export function forgetAll(): void {
  owner++;
  states.clear();
  memory = [];
  clearReturn();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // 使えない端末では、もともと残っていない
  }
}
