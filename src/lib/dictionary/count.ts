/**
 * 項目の回数を数える (純粋関数)。本人のブログ + トークの文を、項目の「数える書き方」(正規表現) で数え、
 * 合計・出どころ別・月ごと・はじめて・さいご・見つかった使用例を返す。
 * 毎日の cron (`/api/cron/dictionary-stats`) と、項目の保存のたびに呼ぶ。
 */
import { compilePattern, jstMonth, snippet, type CorpusDoc, type DictionarySource } from "./text";

export interface Occurrence {
  assetId: string;
  at: string | null;
  src: DictionarySource;
  title: string;
  text: string;
}

export interface EntryCount {
  total: number;
  docCount: number;
  bySource: Partial<Record<DictionarySource, number>>;
  monthly: Record<string, number>;
  first: Occurrence | null;
  lastAt: string | null;
  /** 見つかった使用例 (古い順)。多い語は、はじめての 1 件 + 新しい方から MAX_OCCURRENCES - 1 件 */
  occurrences: Occurrence[];
}

export const MAX_OCCURRENCES = 300;

/** 投稿を古い順に並べる (日時の無いものは最後) */
export function sortCorpus(docs: CorpusDoc[]): CorpusDoc[] {
  return [...docs].sort((a, b) => (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity));
}

/** 1 投稿の中で当たった範囲 (複数の書き方が重なったら 1 回に数える) */
export function matchSpans(text: string, regexes: RegExp[]): [number, number][] {
  const spans: [number, number][] = [];
  for (const re of regexes) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (m[0].length === 0) continue;
      spans.push([m.index!, m.index! + m[0].length]);
    }
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] < last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  return merged;
}

/**
 * docs は古い順に並べておく (sortCorpus)。壊れた書き方は無視する
 */
export function countEntry(patterns: string[], docs: CorpusDoc[]): EntryCount {
  const regexes = patterns.map(compilePattern).filter((r): r is RegExp => r !== null);
  const out: EntryCount = { total: 0, docCount: 0, bySource: {}, monthly: {}, first: null, lastAt: null, occurrences: [] };
  if (regexes.length === 0) return out;
  const all: Occurrence[] = [];
  for (const d of docs) {
    const spans = matchSpans(d.text, regexes);
    if (spans.length === 0) continue;
    out.total += spans.length;
    out.docCount += 1;
    out.bySource[d.src] = (out.bySource[d.src] ?? 0) + spans.length;
    if (d.at) {
      const m = jstMonth(d.at);
      out.monthly[m] = (out.monthly[m] ?? 0) + spans.length;
      out.lastAt = d.at.toISOString();
    }
    for (const [s, e] of spans) {
      all.push({ assetId: d.assetId, at: d.at?.toISOString() ?? null, src: d.src, title: d.title, text: snippet(d.text, s, e) });
    }
  }
  out.first = all[0] ?? null;
  out.occurrences = all.length <= MAX_OCCURRENCES ? all : [all[0], ...all.slice(all.length - (MAX_OCCURRENCES - 1))];
  return out;
}
