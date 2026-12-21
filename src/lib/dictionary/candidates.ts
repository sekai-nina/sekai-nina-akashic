/**
 * 辞典の候補を出す (純粋関数)。坂井新奈の文と他のメンバーの文の、文字の連なり (2〜10 字。記号・絵文字は 1 字から) を数え、
 * 本人が他のメンバーよりよく使うものを対数尤度比で並べる。形態素解析の辞書は使わない
 * (造語・顔文字は辞書に無く、辞書ファイルは sekai のディスクを食うため)。docs/nina-dictionary-design.md の 2 節
 */
import { escapeRegExp, jstMonth, snippet, type CorpusDoc, type DictionarySource } from "./text";

const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });
const words = new Intl.Segmenter("ja", { granularity: "word" });

/** 区切り (連なりをまたがせない): 空白と、ふつうの句読点・括弧 */
const BREAK_RE = /^[\s、。，．,.!！?？・「」『』（）()【】［］\[\]<>＜＞《》〈〉"'“”‘’…‥:：;；/／\\|｜~〜～ー\-—–_=＝+＋*＊#＃&＆@＠%％^＾`｀]+$/u;
/** 文字 (かな・漢字・英数字)。これ以外の 1 字 (絵文字・顔文字の部品) は 1 字でも候補にする */
const LETTER_RE = /[\p{L}\p{N}]/u;

export const MIN_LEN = 2;
export const MAX_LEN = 10;

interface Unit {
  g: string;
  /** この字の前が語の切れ目か */
  start: boolean;
  /** この字の後が語の切れ目か */
  end: boolean;
}

/**
 * 本文を、区切りで切った「連なり」(grapheme の配列) にする。語の切れ目 (Intl.Segmenter の word) も添える。
 * 連なりは語の切れ目で始まり語の切れ目で終わるものだけを数える (「坂井新奈」の「井新」のような語の途中を拾わない)
 */
export function units(text: string): Unit[][] {
  const bounds = new Set<number>();
  for (const w of words.segment(text)) {
    bounds.add(w.index);
    bounds.add(w.index + w.segment.length);
  }
  const out: Unit[][] = [];
  let cur: Unit[] = [];
  for (const { segment, index } of graphemes.segment(text)) {
    if (BREAK_RE.test(segment)) {
      if (cur.length) out.push(cur);
      cur = [];
    } else cur.push({ g: segment, start: bounds.has(index), end: bounds.has(index + segment.length) });
  }
  if (cur.length) out.push(cur);
  return out;
}

export function runs(text: string): string[][] {
  return units(text).map((r) => r.map((u) => u.g));
}

/** 1 投稿に出る連なり (重複あり)。cb に (語) を渡す */
export function eachGram(text: string, cb: (g: string) => void, maxLen = MAX_LEN): void {
  for (const r of units(text)) {
    for (let i = 0; i < r.length; i++) {
      if (!r[i].start) continue;
      let g = "";
      for (let k = 0; k < maxLen && i + k < r.length; k++) {
        g += r[i + k].g;
        if (!r[i + k].end) continue;
        if (k + 1 >= MIN_LEN || !LETTER_RE.test(g)) cb(g);
      }
    }
  }
}

/** 候補にしない語 (名乗り・お知らせの定型・数字だけ) */
const STOP_RE = /坂井|新奈|奈です|神奈川|高校|◯|ありがとう|出身|年生|[0-9０-９]+歳|ありがとうござ|おめでとうござ|こちら|詳細|発売|シングル|^[0-9０-９a-zA-Z]+$/u;

export interface OtherDoc {
  who: string;
  text: string;
}

export interface Candidate {
  term: string;
  pattern: string;
  kind: "symbol" | null;
  score: number;
  count: number;
  docCount: number;
  otherCount: number;
  otherMembers: number;
  firstAssetId: string | null;
  firstAt: string | null;
  monthly: Record<string, number>;
  bySource: Partial<Record<DictionarySource, number>>;
  examples: { assetId: string; at: string | null; src: DictionarySource; title: string; text: string }[];
}

function occurrences(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n++;
  return Math.max(1, n);
}

function logLikelihood(a: number, b: number, c: number, d: number): number {
  const e1 = (c * (a + b)) / (c + d);
  const e2 = (d * (a + b)) / (c + d);
  let s = 0;
  if (a) s += a * Math.log(a / e1);
  if (b) s += b * Math.log(b / e2);
  return 2 * s;
}

interface NinaStat {
  count: number;
  docs: number;
  months: Set<string>;
  lastDoc: number;
}

export interface CandidateOptions {
  /** 本人の投稿の数がこれ未満の語は落とす */
  minDocs?: number;
  /** またがる月の数がこれ未満の語は落とす */
  minMonths?: number;
  /** 他のメンバーと比べた割合がこれ未満の語は落とす */
  minRatio?: number;
  limit?: number;
}

/**
 * nina は古い順に並べておく。others は数えるだけなので順は問わない (大きいので iterable で流してよい)
 */
export function findCandidates(nina: CorpusDoc[], others: Iterable<OtherDoc>, opts: CandidateOptions = {}): Candidate[] {
  const { minDocs = 3, minMonths = 2, minRatio = 6, limit = 200 } = opts;
  // 1. 本人の連なりを数える
  const stat = new Map<string, NinaStat>();
  let ninaChars = 0;
  nina.forEach((d, idx) => {
    ninaChars += d.text.length;
    const month = d.at ? jstMonth(d.at) : "";
    eachGram(d.text, (g) => {
      let s = stat.get(g);
      if (!s) stat.set(g, (s = { count: 0, docs: 0, months: new Set(), lastDoc: -1 }));
      s.count++;
      if (s.lastDoc !== idx) {
        s.docs++;
        s.lastDoc = idx;
        if (month) s.months.add(month);
      }
    });
  });
  const keep = new Map<string, NinaStat>();
  for (const [g, s] of stat) {
    if (s.docs >= minDocs && s.months.size >= minMonths && !STOP_RE.test(g)) keep.set(g, s);
  }
  stat.clear();

  // 2. 他のメンバーでは、残った語だけを数える
  const other = new Map<string, { count: number; who: Set<string> }>();
  let otherChars = 0;
  for (const o of others) {
    otherChars += o.text.length;
    eachGram(o.text, (g) => {
      if (!keep.has(g)) return;
      let s = other.get(g);
      if (!s) other.set(g, (s = { count: 0, who: new Set() }));
      s.count++;
      s.who.add(o.who);
    });
  }

  // 3. 割合と対数尤度比
  type Row = { term: string; s: NinaStat; oc: number; ow: number; score: number };
  let rows: Row[] = [];
  for (const [g, s] of keep) {
    const o = other.get(g);
    const oc = o?.count ?? 0;
    const ratio = s.count / ninaChars / ((oc + 0.5) / Math.max(1, otherChars));
    if (ratio < minRatio) continue;
    rows.push({ term: g, s, oc, ow: o?.who.size ?? 0, score: logLikelihood(s.count, oc, ninaChars, otherChars) });
  }

  // 4. 重なりをまとめる: 長い語が回数のほとんど (9 割) を持っていれば、中に含まれる短いほうを落とす
  //    (「˘͈」は「˘͈ᵕ˘͈」の中に 2 回出るので、長い語の回数 × 中に出る回数 と比べる)
  const count = new Map(rows.map((r) => [r.term, r.s.count]));
  const covered = new Set<string>();
  for (const r of rows) {
    const gs = [...graphemes.segment(r.term)].map((x) => x.segment);
    for (let i = 0; i < gs.length; i++) {
      for (let j = i + 1; j <= gs.length; j++) {
        if (j - i === gs.length) continue;
        const sub = gs.slice(i, j).join("");
        const c = count.get(sub);
        if (c !== undefined && r.s.count * occurrences(r.term, sub) >= c * 0.9) covered.add(sub);
      }
    }
  }
  rows = rows.filter((r) => !covered.has(r.term));
  rows.sort((a, b) => b.score - a.score);
  rows = rows.slice(0, limit);

  // 5. 例文・月ごと・出どころ
  return rows.map((r) => describe(r.term, nina, { score: r.score, otherCount: r.oc, otherMembers: r.ow }));
}

/** 候補 1 語ぶんの根拠 (回数・はじめて・月ごと・例文 3 件) を本人の文から作る */
export function describe(
  term: string,
  nina: CorpusDoc[],
  extra: { score: number; otherCount: number; otherMembers: number },
): Candidate {
  const hits: { d: CorpusDoc; i: number }[] = [];
  const bySource: Partial<Record<DictionarySource, number>> = {};
  const monthly: Record<string, number> = {};
  const docs = new Set<string>();
  for (const d of nina) {
    let i = d.text.indexOf(term);
    while (i >= 0) {
      hits.push({ d, i });
      docs.add(d.assetId);
      bySource[d.src] = (bySource[d.src] ?? 0) + 1;
      if (d.at) {
        const m = jstMonth(d.at);
        monthly[m] = (monthly[m] ?? 0) + 1;
      }
      i = d.text.indexOf(term, i + term.length);
    }
  }
  const picks = hits.length ? [...new Set([0, Math.floor(hits.length / 2), hits.length - 1])] : [];
  const first = hits[0]?.d;
  return {
    term,
    pattern: escapeRegExp(term),
    kind: /[\p{L}\p{N}]/u.test(term) ? null : "symbol",
    score: Math.round(extra.score * 10) / 10,
    count: hits.length,
    docCount: docs.size,
    otherCount: extra.otherCount,
    otherMembers: extra.otherMembers,
    firstAssetId: first?.assetId ?? null,
    firstAt: first?.at?.toISOString() ?? null,
    monthly,
    bySource,
    examples: picks.map((p) => {
      const { d, i } = hits[p];
      return { assetId: d.assetId, at: d.at?.toISOString() ?? null, src: d.src, title: d.title, text: snippet(d.text, i, i + term.length) };
    }),
  };
}
