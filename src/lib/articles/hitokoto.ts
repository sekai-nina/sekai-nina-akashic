/**
 * スナップ (`type: attribute`) の「ひとこと」。公開サイトで題に添えて出す短い言葉
 * (題「好きなおでんの具」→「一番は餅巾着」)。規則はここに 1 つだけ置く。DB に触らない純粋関数。
 *
 * - `Article.hitokoto`: null = まだ書いていない / "" = なし (短くすると誤解になる) / それ以外 = ひとこと
 * - `Article.hitokotoBodyHash`: 人が確認したときの題と本文の指紋。null = 未確認
 * - サイトに出すのは「スナップ・ひとことがある・確認済み・確認したときから題と本文が変わっていない」ものだけ
 *   (`publishableHitokoto`)。書き出しは `buildFrontmatter` がこれを通すので、呼び出し側は絞らなくてよい
 */
import { FOOTNOTE_SOURCE } from "./footnotes";

/** 1 行に収まる長さ (コードポイントで数える) */
export const HITOKOTO_MAX = 16;
/** 「なし」を表す書き方 */
export const HITOKOTO_NONE = "なし";

export interface HitokotoArticle {
  type?: string | null;
  title?: string | null;
  body?: string | null;
  hitokoto?: string | null;
  hitokotoBodyHash?: string | null;
}

/** DB に持つ 2 つの列 */
export interface StoredHitokoto {
  hitokoto: string | null;
  hitokotoBodyHash: string | null;
}

/** ひとことを持つ記事か */
export const hasHitokotoField = (type: string | null | undefined) => type === "attribute";

export const hitokotoLength = (text: string) => [...text].length;

/** 入力を保存する形にする。「なし」と空は ""。両端の「」と終わりの句点は外す */
export function cleanHitokoto(raw: string): string {
  let s = raw.replace(/[\s\u200b\ufeff]+/gu, " ").trim();
  const quoted = /^「([^「」]*)」$/u.exec(s);
  if (quoted) s = quoted[1].trim();
  s = s.replace(/。$/u, "");
  return s === HITOKOTO_NONE ? "" : s;
}

/** 保存できないときの理由。保存できるなら null */
export function hitokotoError(text: string): string | null {
  const n = hitokotoLength(text);
  if (n > HITOKOTO_MAX) return `ひとことは ${HITOKOTO_MAX} 字までです（いま ${n} 字）`;
  if (/\^\[|\[\[|https?:\/\//u.test(text)) return "ひとことに脚注・リンクは入れられません";
  return null;
}

/**
 * AI の答えを保存する形にする。読めない答え・長すぎる答えは null (= まだ書いていない)。
 * 切り詰めると意味が変わるので、長いものは直さずに捨てる
 */
export function hitokotoFromAi(raw: string | null | undefined): string | null {
  if (raw == null || raw.trim() === "") return null;
  const s = cleanHitokoto(raw);
  return hitokotoError(s) ? null : s;
}

const FOOTNOTE = new RegExp(FOOTNOTE_SOURCE, "gu");

/**
 * 比べるための本文。空白・改行・脚注・句読点・Markdown の飾りの違いは見ない
 * (細かい直しのたびに「古いかもしれない」にしない)。言葉や数が変われば必ず変わる
 */
function essence(text: string): string {
  return text
    .normalize("NFKC")
    .replace(FOOTNOTE, "")
    .replace(/\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/gu, "$1")
    .replace(/^[ \t]*(?:[-*+>]|#{1,6}|\d+\.)[ \t]+/gmu, "")
    .replace(/[\s\u200b\ufeff\ufe0f*`]+/gu, "")
    // 数の間の記号は意味を持つ (36.5 と 365、3、4 と 34)
    .replace(/(?<!\d)[、。,.]+|[、。,.]+(?!\d)/gu, "");
}

/** 題と本文の指紋。画面とサーバーで同じ値になる (暗号の用途ではない。cyrb53) */
export function hitokotoFingerprint(title: string | null | undefined, body: string | null | undefined): string {
  const s = `${essence(title ?? "")}\n${essence(body ?? "")}`;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/**
 * - `unset`: まだ書いていない
 * - `unconfirmed`: 書いてあるが、人が確認していない
 * - `stale`: 確認したあとで題か本文が変わった (古いかもしれない)
 * - `ok`: 確認済み (「なし」も含む)
 */
export type HitokotoState = "unset" | "unconfirmed" | "stale" | "ok";

export function hitokotoState(a: HitokotoArticle): HitokotoState {
  if (a.hitokoto == null) return "unset";
  if (!a.hitokotoBodyHash) return "unconfirmed";
  return a.hitokotoBodyHash === hitokotoFingerprint(a.title, a.body) ? "ok" : "stale";
}

/** 人の確認を待っているか (未確認か、古いかもしれない) */
export function hitokotoNeedsCheck(a: HitokotoArticle): boolean {
  const state = hasHitokotoField(a.type) ? hitokotoState(a) : "unset";
  return state === "unconfirmed" || state === "stale";
}

/**
 * 取り込みで残すひとこと。「なし」「未確認」「古いかもしれない」はファイルに出ないので、ファイルに無いだけなら DB のものを残す。
 * GitHub 側で書き換えられていたときだけファイルのものにする
 */
export function mergeImportedHitokoto(db: StoredHitokoto, file: StoredHitokoto): StoredHitokoto {
  const from = file.hitokoto == null || file.hitokoto === db.hitokoto ? db : file;
  return { hitokoto: from.hitokoto, hitokotoBodyHash: from.hitokotoBodyHash };
}

/** サイトに出すひとこと。出さないなら null */
export function publishableHitokoto(a: HitokotoArticle): string | null {
  return hasHitokotoField(a.type) && a.hitokoto && hitokotoState(a) === "ok" ? a.hitokoto : null;
}

export interface HitokotoPlan {
  data: StoredHitokoto;
  /** 書くものがある */
  changed: boolean;
  /** サイトに送る中身が変わる (`dirty` を立てる) */
  outputChanged: boolean;
}

/**
 * 書き換えたあとの列。`confirm` は、人がその言葉をいまの本文と見比べたとき (手で書いた・「確認済みにする」を付けた)。
 * 確認していない書き換えは「未確認」に戻る。値が同じなら、前の確認を残す
 */
export function planHitokoto(a: HitokotoArticle, next: { value: string | null; confirm: boolean }): HitokotoPlan {
  const before: StoredHitokoto = { hitokoto: a.hitokoto ?? null, hitokotoBodyHash: a.hitokotoBodyHash ?? null };
  const { value } = next;
  const data: StoredHitokoto = {
    hitokoto: value,
    hitokotoBodyHash: value === null ? null : next.confirm ? hitokotoFingerprint(a.title, a.body) : value === before.hitokoto ? before.hitokotoBodyHash : null,
  };
  return {
    data,
    changed: data.hitokoto !== before.hitokoto || data.hitokotoBodyHash !== before.hitokotoBodyHash,
    outputChanged: publishableHitokoto({ ...a, ...data }) !== publishableHitokoto(a),
  };
}
