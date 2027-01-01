/** 見返す画面の「ほか」(雑誌・ラジオ・Instagram・X 公式)。docs/look-back-design.md。DB を触らない */
import { instaAccountName } from "@/lib/insta/account-names";
import type { QuotedRange } from "@/lib/articles/asset-references";
import type { TextRange } from "@/lib/text-ranges";
import type { Piece } from "./talks";

export const MORE_KINDS = [
  { key: "magazine", name: "雑誌", unit: "冊" },
  { key: "radio", name: "ラジオ", unit: "回" },
  { key: "instagram", name: "Instagram", unit: "件" },
  { key: "x_official", name: "X 公式", unit: "件" },
] as const;
export type MoreKind = (typeof MORE_KINDS)[number];
export type MoreKey = MoreKind["key"];

export const moreKind = (key: unknown): MoreKind | undefined => MORE_KINDS.find((k) => k.key === key);
export const moreListHref = (key: MoreKey) => `/look-back/more/${key}`;
export const moreReadHref = (key: MoreKey, itemKey: string) => `/look-back/more/read?${new URLSearchParams({ kind: key, key: itemKey })}`;

/** 一覧の 1 行 (1 冊・1 回・1 件)。新しい順に並べる */
export interface MoreRow {
  key: string;
  title: string;
  date: string | null;
  photos: number;
  videos: number;
  voice: boolean;
  clips: number;
  /** クリップし切った観点 → 付けた日時 */
  done: Record<string, string>;
}

/** 選んでクリップできる文 (本文・読み取った文字・文字起こし) */
export interface MoreText {
  id: string;
  assetId: string;
  /** どこの文か。「p.012 の文字」。本文なら空 */
  label: string;
  content: string;
  textType: string;
  clips: (TextRange & { text: string })[];
  quoted: QuotedRange[];
  /** 新奈の話が出る所に色を付ける言葉 */
  terms: string[];
}

export type MorePiece = Piece & { large: string | null };

export interface MoreItem {
  key: string;
  title: string;
  date: string | null;
  /** 素材の画面を開く番号 */
  assetId: string | null;
  /** 元のページ */
  url: string | null;
  pieces: MorePiece[];
  texts: MoreText[];
  /** 本文の素材に付いているが、本文の中の場所が分からないクリップ (本文が直された・言葉なしで入れた) */
  loose: { id: string; text: string; note: string }[];
}

const INSTA = /^([\w.]+) (story|image|video|post)\b/;

/** 機械的な題を「誰の」が分かる名前に直す。ストーリーズは 1 人分が 1 件にまとまっている */
export function moreTitle(key: MoreKey, title: string): string {
  const insta = key === "instagram" ? title.trim().match(INSTA) : null;
  return insta ? `${instaAccountName(insta[1])}の${insta[2] === "story" ? "ストーリーズ" : "投稿"}` : title.trim() || "(無題)";
}

/** 1 つずつの短い名前。誌面は「p.012」、ストーリーズは「9/30 14:59」 */
export function pieceLabel(key: MoreKey, title: string, whole: string, i: number): string {
  const t = title.trim();
  const story = key === "instagram" ? t.match(/(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}:\d{2})/) : null;
  if (story) return `${Number(story[2])}/${Number(story[3])} ${story[4]}`;
  const rest = t.startsWith(whole.trim()) ? t.slice(whole.trim().length).trim() : "";
  return rest || `${i + 1}つ目`;
}

/** 誌面は表紙を先に、あとはページ順 (題の番号)。ほかは日付順 */
export function arrangePieces<T extends { title: string; canonicalDate: Date | null; createdAt: Date }>(key: MoreKey, pieces: readonly T[]): T[] {
  const cover = (p: T) => (key === "magazine" && p.title.includes("表紙") ? 0 : 1);
  const date = (p: T) => (key === "magazine" ? 0 : (p.canonicalDate?.getTime() ?? 0));
  return [...pieces].sort((a, b) => cover(a) - cover(b) || date(a) - date(b) || a.title.localeCompare(b.title, "ja", { numeric: true }) || a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * 開いた 1 件からの並び。今の観点でまだのものを開いたら「まだ」だけを、ほかは全部を、新しい順に。
 * 開いたときに決めて、印を付けても動かさない
 */
export function moreSequence(rows: readonly MoreRow[], key: string, viewpoint: string | null): { keys: string[]; undone: boolean } {
  const undone = !!viewpoint && !rows.find((r) => r.key === key)?.done[viewpoint];
  const keys = rows.filter((r) => !undone || !r.done[viewpoint!]).map((r) => r.key);
  return keys.includes(key) ? { keys, undone } : { keys: [key], undone: false };
}
