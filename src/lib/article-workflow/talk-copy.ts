/**
 * AI の案に、トーク (有料のメッセージ) の文の写しが入っていないかを見る。DB に触らない純粋関数。
 * 素材の読み込みと、公開の文・固有名詞の用意は `src/lib/domain/talk-copy.ts` の `findTalkCopies`。
 *
 * - トークの本文と `MIN_TALK_COPY_CHARS` 字以上続けて同じ所を探す。空白・改行・脚注 (`^[n]`)・Markdown の記号は
 *   無いものとして数える (途中に脚注を挟んだり、改行をつめたりした写しも拾う)
 * - 固有名詞・日付・助詞だけの重なり、公開の文 (ブログなど) にもある重なりは除く
 * - 同じ URL が載っているだけの重なりは除く。前後の文まで 1 字でも同じなら、URL ごと残す
 */

/** 何字続けて同じなら写しとみなすか */
export const MIN_TALK_COPY_CHARS = 12;

/** 画面・エラーに出す文言 */
export const TALK_COPY_MESSAGE = "トークの文とほぼ同じです";

export interface TalkText {
  /** どのトークか (アセットの題) */
  label: string;
  text: string;
}

export interface TalkCopy {
  /** 案の中の重なっている所 (案の文字のまま。脚注・改行を含むことがある) */
  text: string;
  /** 重なっているトークの題 */
  label: string;
}

/** 数えないもの: 脚注・画像の位置印・空白・Markdown の強調とリンクの記号・行頭の箇条書き / 引用 / 見出し */
const SKIP = /\^\[E?\d+(?:@[\d:]+)?\]|\{\{IMG:[A-Za-z0-9_-]+\}\}|^[ \t]*(?:[-*+>]|#{1,6}|\d+\.)[ \t]+|[\s\u200b\ufe0f*`]|\[\[|\]\]/gmu;

/** URL。日本語・空白・Markdown の括弧で切る (後ろに続く文を URL に含めない) */
const URL_TEXT = /https?:\/\/[A-Za-z0-9\-._~:/?#@!$&'+,;=%]+/g;

interface Normalized {
  /** 比べる文字 (コードポイントごと) */
  chars: string[];
  /** 各文字の、もとの文での始まりと終わり */
  start: number[];
  end: number[];
}

function normalize(text: string): Normalized {
  const out: Normalized = { chars: [], start: [], end: [] };
  const push = (from: number, to: number) => {
    let at = from;
    for (const ch of text.slice(from, to)) {
      // 全角・半角と大文字・小文字の違いは見ない。1 字が複数字に開くもの (… など) は字数が変わるのでそのまま
      const folded = ch.normalize("NFKC").toLowerCase();
      out.chars.push([...folded].length === 1 ? folded : ch);
      out.start.push(at);
      at += ch.length;
      out.end.push(at);
    }
  };
  let last = 0;
  for (const m of text.matchAll(SKIP)) {
    push(last, m.index);
    last = m.index + m[0].length;
  }
  push(last, text.length);
  return out;
}

/** URL に当たる字に印を付ける */
function urlMask(text: string, n: Normalized): boolean[] {
  const urls = [...text.matchAll(URL_TEXT)].map((m) => [m.index, m.index + m[0].length]);
  let u = 0;
  return n.start.map((at, i) => {
    while (u < urls.length && urls[u][1] <= at) u++;
    return u < urls.length && urls[u][0] <= at && n.end[i] <= urls[u][1];
  });
}

/** 続いた `MIN_TALK_COPY_CHARS` 字の並びをすべて返す */
function windows(chars: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + MIN_TALK_COPY_CHARS <= chars.length; i++) out.push(chars.slice(i, i + MIN_TALK_COPY_CHARS).join(""));
  return out;
}

const windowSet = (texts: string[]) => new Set(texts.flatMap((t) => windows(normalize(t).chars)));

/** 日付・時刻・数、記号、名前をつなぐ助詞・敬称 */
const PLAIN = /\d+(?:年|月|日|時|分|秒|歳|回|期生?|人|枚|本|個)?頃?|[月火水木金土日]曜日?|[\p{P}\p{S}]|さん|ちゃん|くん|から|まで|[とのはがにでをもへや]/gu;

/** 固有名詞・日付・助詞に当たる字に印を付ける */
function plainMask(chars: string[], names: readonly string[]): boolean[] {
  const mask = new Array<boolean>(chars.length).fill(false);
  const text = chars.join("");
  // 文字列の位置 → 字の番号 (絵文字は 2 つ分の長さがある)
  const at: number[] = [];
  chars.forEach((c, i) => {
    for (let k = 0; k < c.length; k++) at.push(i);
  });
  const mark = (from: number, length: number) => {
    for (let k = from; k < from + length; k++) mask[at[k]] = true;
  };
  for (const name of new Set(names.map((n) => normalize(n).chars.join("")))) {
    if ([...name].length < 2) continue;
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + name.length)) mark(i, name.length);
  }
  for (const m of text.matchAll(PLAIN)) mark(m.index, m[0].length);
  return mask;
}

/**
 * 案の中の、トークの文とほぼ同じ所を返す (案に出てくる順)。
 * `names` は固有名詞 (人・場所・作品など)、`publicTexts` は公開の文、`baseline` は案の前からあった文 (人が書いた本文)
 */
export function detectTalkCopies(
  proposal: string,
  talks: readonly TalkText[],
  allow: { names?: readonly string[]; publicTexts?: readonly string[]; baseline?: string } = {}
): TalkCopy[] {
  const p = normalize(proposal);
  const grams = windows(p.chars);
  if (grams.length === 0 || talks.length === 0) return [];
  const wanted = new Set(grams);
  /** 並び → 最初に見つけたトークの題 */
  const hit = new Map<string, string>();
  /** トークの URL の外にもある並び。案では URL に見えても、文の写し (空白をつめて URL に続けたものなど) */
  const prose = new Set<string>();
  for (const t of talks) {
    const n = normalize(t.text);
    const url = urlMask(t.text, n);
    windows(n.chars).forEach((g, i) => {
      if (!wanted.has(g)) return;
      if (!hit.has(g)) hit.set(g, t.label);
      if (!url.slice(i, i + MIN_TALK_COPY_CHARS).every(Boolean)) prose.add(g);
    });
  }
  if (hit.size === 0) return [];
  const known = windowSet([...(allow.publicTexts ?? []), allow.baseline ?? ""]);
  const mask = plainMask(p.chars, allow.names ?? []);
  const url = urlMask(proposal, p);

  const out: TalkCopy[] = [];
  /** `urlOnly`: ここまで URL しか重なっていない。文が 1 字でも入れば、URL ごと写しとして返す */
  let open: { from: number; to: number; label: string; urlOnly: boolean } | null = null;
  const close = () => {
    if (open && !open.urlOnly) out.push({ text: proposal.slice(p.start[open.from], p.end[open.to]), label: open.label });
    open = null;
  };
  grams.forEach((g, i) => {
    const label = hit.get(g);
    if (label === undefined || known.has(g)) return;
    const to = i + MIN_TALK_COPY_CHARS - 1;
    if (mask.slice(i, to + 1).every(Boolean)) return;
    const urlOnly = !prose.has(g) && url.slice(i, to + 1).every(Boolean);
    if (open && i <= open.to + 1) {
      open.to = to;
      open.urlOnly &&= urlOnly;
      return;
    }
    close();
    open = { from: i, to, label, urlOnly };
  });
  close();
  return out;
}

/** 画面用: 文を「重なっている所」と「それ以外」に切り分ける */
export function splitByTalkCopies(text: string, copies: readonly TalkCopy[]): { text: string; copy: TalkCopy | null }[] {
  const out: { text: string; copy: TalkCopy | null }[] = [];
  let rest = text;
  for (const copy of copies) {
    const at = copy.text ? rest.indexOf(copy.text) : -1;
    if (at < 0) continue;
    if (at > 0) out.push({ text: rest.slice(0, at), copy: null });
    out.push({ text: copy.text, copy });
    rest = rest.slice(at + copy.text.length);
  }
  if (rest) out.push({ text: rest, copy: null });
  return out;
}
