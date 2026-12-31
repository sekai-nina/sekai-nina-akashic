/**
 * 記事が引用している言葉を取り出し、素材の本文のどこに当たるかを探す。DB に触らない純粋関数。
 *
 * アセット詳細で「ここはもう記事にした」を分からせ、同じ言葉を重ねてクリップしないようにする。
 * 名言の記事は本文に脚注 (`^[n]`) が無いので、番号ではなく引用ブロック (`>`) の言葉そのもので突き合わせる。
 *
 * **見つからないときは無理に当てない。** 字のとおり同じ所を手がかりにし、つなぐのはその間の数字以内の違い
 * (手で写したときの漢字とかな・助詞の抜けなど) だけ
 */
import { IMG_PLACEHOLDER_RE } from "@/lib/utils";
import { footnoteRe } from "./footnotes";

/** 引用がまるごと当たるときに要る字数。これより短い言葉はどこにでも出てくる */
const MIN_WHOLE = 6;
/** 本文に 2 か所以上ある言葉・分けて当てる 1 切れに要る字数 */
const MIN_PIECE = 10;
/** 続けて当たっている所の途中で、違っていてもつなぐ字数。その先でまた `MIN_RESUME` 字以上同じになること */
const MAX_SLIP = 4;
const MIN_RESUME = 4;
/** まるごとでは当たらない引用の、何割が字のとおり見つかれば「この素材の引用」とみなすか */
const MIN_COVERAGE = 0.75;

export interface ArticleQuote {
  /** 引用の言葉 (記法を除いたもの。改行は残す) */
  text: string;
  /** 引用の中か、すぐ下の行に付いた脚注の番号 */
  nos: number[];
  /** 折りたたみなどの囲み (`> [!toggle]`)。引用とは限らないので、本文に当たったときだけ引用として扱う */
  callout: boolean;
}

/** content の添字 (end は含まない) */
export interface QuoteRange {
  start: number;
  end: number;
}

const QUOTE_LINE = /^[ \t]*>/;
const CALLOUT = /^\[![^\]]*\]/;

/** 記事の本文の引用ブロック (`>` で始まる行の連なり)。書かれた順 */
export function articleQuotes(body: string): ArticleQuote[] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const out: ArticleQuote[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!QUOTE_LINE.test(lines[i])) continue;
    const from = i;
    while (i + 1 < lines.length && QUOTE_LINE.test(lines[i + 1])) i++;
    const block = lines.slice(from, i + 1).map((l) => l.replace(/^(?:[ \t]*>)+[ \t]?/, ""));
    const callout = CALLOUT.test(block[0].trim());
    const text = plain((callout ? block.slice(1) : block).join("\n"));
    if (!text) continue;
    // 出典の番号は、引用のすぐ下の行 (`*引用: …*^[1]`) に付くことが多い
    const nos = [...[...block, lines[i + 1] ?? ""].join("\n").matchAll(footnoteRe())].map((m) => Number(m[1]));
    out.push({ text, nos: [...new Set(nos)], callout });
  }
  return out;
}

/** 引用の記法を外す。改行は残す */
function plain(text: string): string {
  return (
    text
      .replace(footnoteRe(), "")
      // `{q}` と、公開サイトの折り返しの指定 (`{nobr}` `{br/}`)
      .replace(/\{\/?(?:q|nobr|br)(?:\s[^}]*)?\/?\}/g, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_m, target: string, label?: string) => label?.trim() || target)
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      // HTML のタグだけ。`<見出し>` のような日本語の文字は残す
      .replace(/<\/?[a-z][^>]*>/gi, "")
      .replace(/(\*\*|__|~~)(?=\S)(.+?)\1/g, "$2")
      // 掛け算の `5*3*2` は残す
      .replace(/(^|[^*\d])\*(?=\S)([^*\n]+)\*(?!\d)/g, "$1$2")
      .split("\n")
      .map((l) => l.replace(/\\$/, "").trim())
      // 引用の中に書いた出典の行
      .filter((l) => !/^(?:引用|出典)元?\s*[:：]/.test(l))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

/** 比べるときに無いものとする: 画像の位置印・空白・見えない字・強調の記号 */
const SKIP = new RegExp(`${IMG_PLACEHOLDER_RE.source}|[\\s\\u00ad\\u200b-\\u200f\\u2060\\ufe0e\\ufe0f\\ufeff*\\\\]+`, "gu");
/** 1 字 (濁点が別の字になっているものは、まとめて 1 字とみなす) */
const CHAR = /.[\u0300-\u036f\u3099\u309a\uff9e\uff9f]*/gsu;
/** 同じとみなす記号。波ダッシュ・ダッシュと長音・引用符 */
const SAME: Record<string, string> = {
  "〜": "~", "∼": "~", "〰": "~",
  "―": "-", "—": "-", "–": "-", "−": "-", "‐": "-", "‑": "-", "─": "-", "ー": "-",
  "“": '"', "”": '"', "‘": "'", "’": "'",
};

interface Normalized {
  text: string;
  /** `text` の添字 → もとの文での始まりと終わり */
  start: number[];
  end: number[];
}

function normalize(text: string): Normalized {
  const chars: string[] = [];
  const start: number[] = [];
  const end: number[] = [];
  const push = (from: number, to: number) => {
    for (const m of text.slice(from, to).matchAll(CHAR)) {
      const same = m[0].normalize("NFKC").toLowerCase().replace(/./gu, (c) => SAME[c] ?? c).replace(/\s/g, "");
      chars.push(same);
      for (let k = 0; k < same.length; k++) {
        start.push(from + m.index);
        end.push(from + m.index + m[0].length);
      }
    }
  };
  let last = 0;
  for (const m of text.matchAll(SKIP)) {
    push(last, m.index);
    last = m.index + m[0].length;
  }
  push(last, text.length);
  return { text: chars.join(""), start, end };
}

/** 突き合わせる側の本文。何本もの記事の引用を当てるので、そろえた形を 1 回だけ作る */
export interface QuoteHaystack {
  content: string;
  normalized: Normalized;
  /** `MIN_PIECE` 字の並び → 本文での位置 (前から)。まるごと当たらない引用があったときに 1 回だけ作る */
  seeds: () => Map<string, number[]>;
}
export function quoteHaystack(content: string): QuoteHaystack {
  const normalized = normalize(content);
  let seeds: Map<string, number[]> | undefined;
  return { content, normalized, seeds: () => (seeds ??= seedIndex(normalized.text)) };
}

/** 長い文字起こしに、当たらない引用を何百も当てても重くならないよう、位置を引けるようにしておく */
function seedIndex(text: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (let i = 0; i + MIN_PIECE <= text.length; i++) {
    const seed = text.slice(i, i + MIN_PIECE);
    const at = out.get(seed);
    if (at) at.push(i);
    else out.set(seed, [i]);
  }
  return out;
}

/** 省いた所の印。まるごと当たらない引用は、ここで分けて当てる */
const OMITTED = /…+|‥+|\.{3,}|・{3,}|[(（［[〔](?:中略|後略|前略|略)[)）］\]〕]|[~〜]\s*(?:中略|後略|前略)\s*[~〜]/;

/** 文字か数字の字数 (記号と絵文字だけの言葉を短いとみなす) */
const weight = (s: string) => s.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

function occurrences(hay: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

/** 引用が本文のどこに当たるか (本文の順)。見つからなければ空 */
export function locateQuote(quote: string, hay: QuoteHaystack): QuoteRange[] {
  const h = hay.normalized;
  const whole = normalize(quote).text;
  const total = weight(whole);
  if (total < MIN_WHOLE) return [];
  // 終わりの絵文字に付く見えない字 (U+FE0F) も含める。境で切ると絵文字が白黒の字になる
  const range = (start: number, end: number): QuoteRange => {
    let last = h.end[end - 1];
    while (/[\ufe0e\ufe0f]/.test(hay.content[last] ?? "")) last++;
    return { start: h.start[start], end: last };
  };

  const found = occurrences(h.text, whole);
  // 短い言葉が何か所にもあると、どれを引用したのか決められない
  if (found.length > 1 && total < MIN_PIECE) return [];
  if (found.length > 0) return found.map((at) => range(at, at + whole.length));

  // 途中を省いた・行を抜いた・写し間違いのある引用: 字のとおり続く所を順に拾う
  const hits: Hit[] = [];
  for (const part of quote.split(OMITTED)) {
    const found = alignPart(part, hay, hits.at(-1)?.end ?? 0);
    // 日付や回だけが違う定型文は、別の日の言葉
    if (!found) return [];
    hits.push(...found);
  }
  if (hits.reduce((sum, x) => sum + x.exact, 0) < total * MIN_COVERAGE) return [];
  return mergeRanges(hits.map((x) => range(x.start, x.end)), hay.content);
}

/** 本文 (そろえた形) の範囲と、そのうち字のとおり同じだった字数 */
interface Hit {
  start: number;
  end: number;
  exact: number;
}

/** 2 つの文の、その位置から続けて同じ長さ */
function sameLength(q: string, i: number, h: string, j: number): number {
  let n = 0;
  while (i + n < q.length && j + n < h.length && q[i + n] === h[j + n]) n++;
  return n;
}

/** 手がかりが何か所にもあるとき、伸ばして比べる数 */
const MAX_CANDIDATES = 50;

/** 引用のひと続きを、本文に順に当てる。当たらずに残った所に数があれば null (数の違う定型文) */
function alignPart(part: string, hay: QuoteHaystack, from: number): Hit[] | null {
  const seeds = hay.seeds();
  let q = "";
  /** 行の頭の位置 (`q` の添字) */
  const heads = new Set<number>();
  for (const line of part.split("\n")) {
    heads.add(q.length);
    q += normalize(line).text;
  }

  const hits: Hit[] = [];
  let rest = "";
  let after = from;
  let i = 0;
  while (i < q.length) {
    const at = seeds.get(q.slice(i, i + MIN_PIECE)) ?? [];
    // 引用は本文の順に抜くので、前の切れより後ろを先に見る。書き出しが同じ文がいくつもあれば、いちばん長く続く所
    const order = [...at.filter((x) => x >= after), ...at.filter((x) => x < after)].slice(0, MAX_CANDIDATES);
    let best: Extended | null = null;
    for (const start of order) {
      const x = extend(q, i, hay.normalized.text, start, heads);
      if (!best || x.exact > best.exact) best = x;
    }
    if (!best || best.exact < MIN_PIECE) {
      rest += q[i++];
      continue;
    }
    hits.push(best);
    after = best.end;
    i = best.next;
  }
  return hits.length > 0 && /\p{N}/u.test(rest) ? null : hits;
}

/** `next` は、引用のうち当て終わった所の次の添字 */
interface Extended extends Hit {
  next: number;
}

/** 引用の `i` と本文の `start` から、同じところが続くかぎり伸ばす */
function extend(q: string, i: number, h: string, start: number, heads: ReadonlySet<number>): Extended {
  let j = start;
  let exact = 0;
  for (;;) {
    let n = sameLength(q, i, h, j);
    const gap = slip(q, i + n, h, j + n);
    // 行を抜いた引用で、次の行の頭がたまたま本文の続きと 1・2 字だけ合ったら、行の終わりまでに戻す
    if (!gap && i + n < q.length) n -= [1, 2].find((k) => k < n && heads.has(i + n - k)) ?? 0;
    exact += weight(q.slice(i, i + n));
    i += n;
    j += n;
    if (!gap) return { start, end: j, exact, next: i };
    i += gap.q;
    j += gap.h;
  }
}

/** 違うと意味が変わる所: 数と打ち消し。書き間違いとしてつながない */
const MEANINGFUL = /\p{N}|[な無][いかくけ]|ませ/u;

/** 数字以内だけ違って、その先がまた同じになる所。違いの小さいものを選ぶ */
function slip(q: string, i: number, h: string, j: number): { q: number; h: number } | null {
  for (let sum = 1; sum <= MAX_SLIP * 2; sum++) {
    for (let dq = Math.max(0, sum - MAX_SLIP); dq <= Math.min(sum, MAX_SLIP); dq++) {
      const dh = sum - dq;
      if (sameLength(q, i + dq, h, j + dh) < MIN_RESUME) continue;
      return MEANINGFUL.test(q.slice(i, i + dq)) || MEANINGFUL.test(h.slice(j, j + dh)) ? null : { q: dq, h: dh };
    }
  }
  return null;
}

/** 重なる範囲・あいだに空白と省略の印しか無い範囲をつなぐ */
function mergeRanges(ranges: QuoteRange[], content: string): QuoteRange[] {
  const out: QuoteRange[] = [];
  for (const r of ranges.sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && (r.start <= last.end || /^[\s.…‥・]*$/.test(content.slice(last.end, r.start)))) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}
