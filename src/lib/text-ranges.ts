/** 本文に色と下線を付ける範囲 (アセット詳細・見返す画面で共通)。位置はどれも content の文字の添字 */
import type { QuotedRange } from "@/lib/articles/asset-references";

/** クリップ済みの抜粋 (#41) */
export interface TextRange {
  id: string;
  start: number;
  end: number;
  /** クリップのメモ。色に乗せる・触れると出す。空なら出さない */
  note: string;
  /** 選んだ言葉。一覧に出す画面だけ */
  text?: string;
}

/** 記事に引用済みの印。クリップは地の色、こちらは下線なので、重なっても両方見える */
export const QUOTED_LINE = "underline decoration-purple-500 decoration-2 underline-offset-[5px]";
/** 吹き出しに出すときの id。同じ記事の引用が重なっても 1 回だけ出す */
export const quotedId = (r: QuotedRange) => `quoted:${r.article.shortId}`;

export interface Segment { start: number; end: number; clips: TextRange[]; quoted: QuotedRange[] }

/**
 * 範囲 (クリップ済みの抜粋と、記事に引用済みの所) で本文を切り分ける。重なりは境界で分割し、
 * どれかに含まれていれば印を付ける (clips / quoted はかかっているもの)。
 * 返す配列は隙間なく覆う。`cuts` は、ほかに切りたい所 (選んでいる範囲の端)
 */
export function splitByRanges(partStart: number, partEnd: number, ranges: readonly TextRange[], quoted: readonly QuotedRange[], cuts: readonly number[] = []): Segment[] {
  const bounds = new Set<number>([partStart, partEnd]);
  for (const at of [...[...ranges, ...quoted].flatMap((r) => [r.start, r.end]), ...cuts]) if (at > partStart && at < partEnd) bounds.add(at);
  const sorted = [...bounds].sort((a, b) => a - b);
  const over = (start: number, end: number) => (r: { start: number; end: number }) => r.start < end && r.end > start;
  return sorted.slice(0, -1).map((start, i) => {
    const end = sorted[i + 1];
    return { start, end, clips: ranges.filter(over(start, end)), quoted: quoted.filter(over(start, end)) };
  });
}

const regexEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 言葉の一致で切り分ける。奇数番目が一致した所。terms は長い語が先（「坂井新奈」>「坂井」） */
export function splitByTerms(text: string, terms: readonly string[]): string[] {
  return terms.length === 0 || !text ? [text] : text.split(new RegExp(`(${terms.map(regexEscape).join("|")})`, "gi"));
}
