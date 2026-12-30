/**
 * 企画のアイテム 1 件ごとの「入れない」の印。DB に触らない純粋関数。
 *
 * 印は差分の「今後足さない」(`exclusionKey`) と同じ `articleExclusions` に置くが、こちらは**アイテムの ID** で持つ。
 * アセットや抜粋の先頭行で持つと、同じブログの別の抜粋・画像の出典になる本文まで一緒に外れるため。
 *
 * - `item:<id>` = 入れない。記事を組み立てる前に素材から外す (`loadDossierForArticle` の `withoutSkipped`) ので、AI にも渡らない
 * - `again:<id>` = 戻した。記事に載っている素材のメモ・抜粋は「取り込んだ時刻のあとに入れたか」で新しいと見るので、
 *   時刻が進んだあとで戻しても出てくるように付ける。次に記事へ入れると消える
 */
import { jsonStringArray } from "@/lib/meetgreet/config";
import { exclusionKey } from "@/lib/meetgreet/append";

const AGAIN = "again:";

export const skippedKey = (itemId: string) => exclusionKey("item", itemId);
export const againKey = (itemId: string) => `${AGAIN}${itemId}`;
export const isAgainKey = (key: string) => key.startsWith(AGAIN);
/** アイテム 1 件ごとの印か (差分の「今後足さない」の一覧には出さない) */
export const isItemMark = (key: string) => key.startsWith("item:") || isAgainKey(key);

/** `again:` の付いたアイテムの ID */
export function againItemIds(stored: Iterable<string>): string[] {
  return [...stored].filter(isAgainKey).map((k) => k.slice(AGAIN.length));
}

/**
 * 印の置き場。器 (MeetGreet / Live) のある企画は器が持ち、無ければ企画が持つ
 * (`article-generate.ts` の `resolveTarget` と同じ)
 */
export function storedExclusions(row: {
  articleExclusions: unknown;
  meetGreet: { articleExclusions: unknown } | null;
  live: { articleExclusions: unknown } | null;
}): string[] {
  return jsonStringArray((row.meetGreet ?? row.live ?? row).articleExclusions);
}

/** 「入れない」にしたアイテムを外す。`assetIds` は、どのアイテムも残らなかったアセット */
export function withoutSkippedItems<T extends { id: string; asset: { id: string } | null }>(
  items: T[],
  stored: readonly string[]
): { items: T[]; assetIds: string[] } {
  const marks = new Set(stored);
  const kept = items.filter((i) => !marks.has(skippedKey(i.id)));
  const left = new Set(kept.flatMap((i) => (i.asset ? [i.asset.id] : [])));
  const gone = items.flatMap((i) => (i.asset && !left.has(i.asset.id) ? [i.asset.id] : []));
  return { items: kept, assetIds: [...new Set(gone)] };
}
