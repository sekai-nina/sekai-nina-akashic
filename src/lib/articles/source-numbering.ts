/**
 * 未反映 (pending) の出典に編集画面で脚注番号を付ける。純粋関数だけを置く (クライアントからも使う)。
 *
 * 企画にアセットを足すと記事には番号の無い未反映の紐づけとして入る (#337)。本文に `^[n]` を
 * 書いてもつながらないので、編集画面で「番号を付ける」を押して番号を予約し、保存で
 * 本文の後に反映済み (applied) にする。既存の番号は変えない。
 */

/** 保存前に番号を予約した未反映の出典 (編集フォームの hidden input で送る) */
export interface NumberedSource {
  /** ArticleSource.id */
  id: string;
  /** 本文に書く `^[n]` の n */
  sourceNo: number;
}

/**
 * 次に予約する番号。**既存の出典と予約済みの番号の最大 + 1。** 本文の `^[n]` は数えない
 * (先に本文へ `^[2]` と書いてから番号を付けたとき、その 2 をつなぐため)
 */
export function nextFreeSourceNo(taken: readonly (number | null)[]): number {
  let max = 0;
  for (const n of taken) if (n != null && n > max) max = n;
  return max + 1;
}

/**
 * フォームから来た予約の JSON を検証する。形が違えば null (改ざん・古いフォーム)。
 * 番号・id の重複はここで弾く (既存の出典との重複は保存時に DB で確かめる)
 */
export function parseNumberedSources(raw: string | null): NumberedSource[] | null {
  if (!raw) return [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(v)) return null;
  const out: NumberedSource[] = [];
  const nos = new Set<number>();
  const ids = new Set<string>();
  for (const item of v) {
    if (!item || typeof item !== "object") return null;
    const { id, sourceNo } = item as Record<string, unknown>;
    if (typeof id !== "string" || id === "" || id.length > 64 || ids.has(id)) return null;
    if (typeof sourceNo !== "number" || !Number.isInteger(sourceNo) || sourceNo < 1 || nos.has(sourceNo)) return null;
    ids.add(id);
    nos.add(sourceNo);
    out.push({ id, sourceNo });
  }
  return out;
}
