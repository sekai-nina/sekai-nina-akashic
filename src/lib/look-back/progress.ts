/**
 * 「どこまで済んだか」の数え方 (docs/look-back-design.md)。DB を触らない。
 * 「続き」の表・一覧・ふぃたんが、みな同じ 1 件ずつ (ブログ 1 本・トーク 1 日・動画 1 本・1 公演・1 冊・1 回) を数える
 */
import type { WatchGroupKey } from "@/lib/watch/groups";

/** 「続き」の表に出す動画のまとまり (出す順) */
export const VIDEO_ROWS = [
  { key: "hinaai", name: "ひなあい" },
  { key: "madamada", name: "まだまだ" },
  { key: "hinanari", name: "ひななり" },
  { key: "hinachan", name: "日向坂ちゃんねる" },
  { key: "official", name: "公式チャンネル" },
  { key: "tv", name: "外番組" },
  { key: "teiten", name: "定点" },
  { key: "showroom", name: "SHOWROOM" },
  { key: "insta", name: "インスタライブ" },
  { key: "mv", name: "MV・メイキング・個人PV" },
  { key: "bluray", name: "Blu-ray" },
  { key: "tiktok", name: "TikTok" },
] as const satisfies readonly { key: WatchGroupKey; name: string }[];

/** 数える 1 件。`key` は印の置き場所 (`doneKey`) */
export interface ProgressItem {
  key: string;
  /** クリップがある */
  clipped: boolean;
}

export interface ProgressRow {
  key: string;
  name: string;
  unit: string;
  total: number;
  /** 種類の一覧 */
  href: string;
  /** クリップのある件数 */
  clipped: number;
  /** 観点 → クリップし切った件数。0 件の観点は入れない */
  done: Record<string, number>;
  /** 観点 → クリップはあるが、まだ済みでない件数 */
  light: Record<string, number>;
  /** 観点 → まだの 1 件目の URL。全部済んでいれば入れない */
  next: Record<string, string>;
}

/** `items` は見る順。`open` は、その観点でまだのものだけを順に見る URL を返す */
export function progressRow<T extends ProgressItem>(
  row: Pick<ProgressRow, "key" | "name" | "unit" | "href">,
  items: readonly T[],
  done: ReadonlyMap<string, ReadonlySet<string>>,
  viewpoints: readonly string[],
  open: (item: T, viewpoint: string) => string
): ProgressRow {
  const out: ProgressRow = { ...row, total: items.length, clipped: items.filter((i) => i.clipped).length, done: {}, light: {}, next: {} };
  for (const v of viewpoints) {
    const left = items.filter((i) => !done.get(i.key)?.has(v));
    if (left.length < items.length) out.done[v] = items.length - left.length;
    out.light[v] = left.filter((i) => i.clipped).length;
    if (left[0]) out.next[v] = open(left[0], v);
  }
  return out;
}
