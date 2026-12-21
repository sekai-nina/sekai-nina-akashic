/**
 * 坂井新奈辞典の文の下ごしらえ (純粋関数)。docs/nina-dictionary-design.md
 */

/** 本人の言葉の出どころ。トークの文字起こし (音声・動画) は talk_voice */
export type DictionarySource = "blog" | "talk" | "talk_voice";

export const DICTIONARY_SOURCE_LABELS: Record<DictionarySource, string> = {
  blog: "ブログ",
  talk: "トーク",
  talk_voice: "トーク (声)",
};

/** 数える対象の 1 投稿 */
export interface CorpusDoc {
  assetId: string;
  src: DictionarySource;
  /** 投稿の日時 (canonicalDate)。無ければ null */
  at: Date | null;
  title: string;
  text: string;
}

/**
 * 本文から数えない部分を落とす。
 * - ブログの画像の印 `{{IMG:…}}`・区切り線 `┈`・URL
 * - トークの宛名の置きかえ `%%%` は「◯◯」にする (例文で読めるように)
 */
export function cleanText(text: string): string {
  return text
    .replace(/\{\{IMG:[^}]*\}\}/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/┈+/g, " ")
    // 見た目の空白に使われる点字の空白・方向の制御文字・ゼロ幅の文字 (絵文字をつなぐ U+200D は残す)
    .replace(/[\u2800\u3000]/g, " ")
    .replace(/[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "")
    .replace(/%%%/g, "◯◯")
    .replace(LONE_SURROGATE_RE, "");
}

/** 片割れのサロゲート (壊れた文字)。JSON に保存できないので落とす */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function wellFormed(s: string): string {
  return s.replace(LONE_SURROGATE_RE, "");
}

/** JST の年月 (例 "2026-07") */
export function jstMonth(d: Date): string {
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 7);
}

/** カタカナをひらがなにする (読みの下書き。漢字はそのまま残るので人が直す) */
export function kataToHira(s: string): string {
  return s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** start〜end の語を中心に、前後 `around` 文字の抜き出し (空白はつめる) */
export function snippet(text: string, start: number, end: number, around = 30): string {
  let s = Math.max(0, start - around);
  let e = Math.min(text.length, end + around);
  // 絵文字など 2 単位の文字を半分で切らない (片割れのサロゲートは JSON に保存できない)
  if (s > 0 && isLowSurrogate(text.charCodeAt(s))) s -= 1;
  if (e < text.length && isLowSurrogate(text.charCodeAt(e))) e += 1;
  return `${s > 0 ? "…" : ""}${text.slice(s, e).replace(/\s+/g, " ").trim()}${e < text.length ? "…" : ""}`;
}

function isLowSurrogate(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

/**
 * 項目の「数える書き方」を正規表現にする。壊れた式・空文字に当たる式は null (保存で弾く)
 */
export function compilePattern(p: string): RegExp | null {
  if (!p.trim()) return null;
  try {
    const re = new RegExp(p, "gu");
    if (re.test("")) return null;
    re.lastIndex = 0;
    return re;
  } catch {
    return null;
  }
}

/** 頻出度 (●1〜5)。回数の目安。サイトの一覧に出す */
export function frequencyLevel(total: number): number {
  if (total >= 100) return 5;
  if (total >= 30) return 4;
  if (total >= 15) return 3;
  if (total >= 7) return 2;
  return 1;
}
