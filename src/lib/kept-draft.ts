/**
 * 書きかけの控え (端末の localStorage)。編集画面ごとに 1 つの鍵を持ち、その中に控えを並べる。
 *
 * 控えは書いた画面ごとに分ける (`id`)。前の控えを「戻す」か「捨てる」か決めないまま書き始めても、
 * 同じ記事を 2 つのタブで開いても、どちらの書きかけも残る
 */
export interface KeptDraft<T> {
  id: string;
  /** 控えた時刻 */
  at: number;
  /** 直し始めたときの保存済みの版。今の版と違えば、そのあとに別の保存が入っている。null = 分からない */
  base: string | null;
  /** 直した欄だけ */
  patch: T;
}

/** 1 つの画面に残す数。決めないまま何度も書き始めたときに、増え続けないようにする */
const MAX = 5;

const isDraft = (d: unknown): d is KeptDraft<unknown> => {
  const x = d as KeptDraft<unknown> | null;
  return typeof x?.id === "string" && typeof x.at === "number" && typeof x.patch === "object" && x.patch !== null;
};

/** 新しい順。読めない・壊れているときは控え無し */
export function readDrafts<T>(key: string): KeptDraft<T>[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(list) ? (list.filter(isDraft) as KeptDraft<T>[]).sort((a, b) => b.at - a.at) : [];
  } catch {
    return [];
  }
}

function write(key: string, list: KeptDraft<unknown>[]) {
  if (list.length) localStorage.setItem(key, JSON.stringify(list));
  else localStorage.removeItem(key);
}

/** 控える。同じ `id` は置き換える。控えられなければ (容量超え・プライベートモード) false */
export function putDraft<T>(key: string, draft: KeptDraft<T>): boolean {
  try {
    write(key, [draft, ...readDrafts(key).filter((d) => d.id !== draft.id)].slice(0, MAX));
    return true;
  } catch {
    return false;
  }
}

export function dropDraft(key: string, id: string): void {
  try {
    const list = readDrafts(key);
    if (list.some((d) => d.id === id)) write(key, list.filter((d) => d.id !== id));
  } catch {
    // 消せなくても作業は続けられる
  }
}

/** Server Action の `redirect()` などは、決まった digest の例外で来る。失敗ではない */
export const isNextSignal = (e: unknown): boolean => String((e as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_");
export const isRedirect = (e: unknown): boolean => String((e as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT");
