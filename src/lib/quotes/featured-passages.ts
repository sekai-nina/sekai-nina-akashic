/**
 * 言葉記事の「名言集に載せる所」(`{q}…{/q}`) の純粋関数 (#206)。
 *
 * 世界新奈の `/quotes` は言葉記事 (`type: quote`) の本文から `{q}…{/q}` だけを拾い、1 組を 1 枚のカードにする
 * (sekai-nina-site `src/utils/quotes.ts` の `extractQuotes`)。言葉記事テンプレートは `{q}` を付けないので、
 * 人が `/quotes/[shortId]` で選ぶ。**選択結果の正は記事本文のマーカー**で、ここはその読み書きだけを持つ。
 *
 * 単位は「引用ブロック」= `>` で始まる行の連なり (空行・地の文で切れる。`>` だけの行は切らない)。
 * テンプレートは抜粋 1 つを 1 ブロックにして書くので (抜粋の中の空行は `>` になる)、ブロック = 抜粋になる。
 *
 * 画面とは「見える文字」の添字でやり取りする。見える文字 = 行頭の `>` と、マーカー (`{q}`・改行の調整の
 * `{nobr}` `{br/}`) を除いた文字。1 つのブロックから離れた所をいくつでも選べる (それぞれ別のカードになる)。
 */

/** サイトの `quoteRegex` と同じ形 (`{q}` / `{q id="…"}` … `{/q}`) */
const SITE_QUOTE_RE = /\{q(?:\s+id=["']([^"']+)["'])?\}([\s\S]*?)\{\/q\}/g;
/** 見える文字に数えないもの。`{nobr}` `{br/}` はサイトの `processLineBreakMarkers` が読む */
const TOKEN_RE = /(\{q(?:\s+id=["'][^"']+["'])?\}|\{\/q\}|\{nobr\}|\{\/nobr\}|\{br\/\})/;
/** 引用行。`>` の直後の空白 1 つまでを接頭辞に含める (書き戻すときにそのまま残す) */
const QUOTE_LINE_RE = /^(\s*>\s?)(.*)$/;

/** 見える文字の添字。`end` は含まない */
export interface TextRange {
  start: number;
  end: number;
}

export interface QuotePassage {
  /** 本文中の引用ブロックの通し番号 (0 始まり)。書き込むときの指定に使う */
  index: number;
  /** 見える文字 (改行は残す) */
  text: string;
  /** 名言集に載る所。前から順で、重ならない */
  selections: TextRange[];
  /** `{nobr}…{/nobr}` の範囲。途中で切ると組が壊れるので、選ぶ範囲はここをまたぐ形に広げる */
  nobr: TextRange[];
  /** 名言集のカードでは消える改行の位置 (`cardText`) */
  dropped: number[];
  /**
   * マーカーがブロックの中で閉じていない (ブロックをまたぐ `{q}` を手で付けた)。
   * 書き換えると対応が壊れるので、画面からは触らせない
   */
  unbalanced: boolean;
}

interface PassageRange {
  /** 本文の行番号 (両端含む) */
  start: number;
  end: number;
}

function isFilled(line: string): boolean {
  const m = line.match(QUOTE_LINE_RE);
  return !!m && m[2].trim() !== "";
}

/** 引用ブロックの範囲。前後の `>` だけの行は含めない (中身の無いブロックは出さない) */
function passageRanges(lines: string[]): PassageRange[] {
  const ranges: PassageRange[] = [];
  let start = -1;
  const close = (end: number) => {
    let s = start;
    let e = end;
    while (s <= e && !isFilled(lines[s])) s++;
    while (e >= s && !isFilled(lines[e])) e--;
    if (s <= e) ranges.push({ start: s, end: e });
    start = -1;
  };
  lines.forEach((line, i) => {
    const quote = QUOTE_LINE_RE.test(line);
    if (quote && start < 0) start = i;
    if (!quote && start >= 0) close(i - 1);
  });
  if (start >= 0) close(lines.length - 1);
  return ranges;
}

function contentOf(line: string): string {
  return line.match(QUOTE_LINE_RE)?.[2] ?? line;
}

/** 取り込んだ本文は CRLF のことがある。行単位で見るので LF に揃える */
function toLines(body: string): string[] {
  return body.replace(/\r\n?/g, "\n").split("\n");
}

interface MarkedRange extends TextRange {
  /** 開きのマーカー (`{q}` か `{q id="…"}`) */
  open: string;
}

interface ParsedPassage {
  text: string;
  selections: MarkedRange[];
  nobr: TextRange[];
  /** `{q}` 以外のマーカーと、その見える文字での位置 */
  tokens: { at: number; raw: string }[];
  unbalanced: boolean;
}

function parsePassage(raw: string): ParsedPassage {
  const out: ParsedPassage = { text: "", selections: [], nobr: [], tokens: [], unbalanced: false };
  let open: { at: number; raw: string } | null = null;
  let nobrAt = -1;
  // 括弧付きの split なので、奇数番目がマーカー
  raw.split(TOKEN_RE).forEach((part, i) => {
    const at = out.text.length;
    if (i % 2 === 0) {
      out.text += part;
    } else if (part === "{/q}") {
      if (!open) out.unbalanced = true;
      else if (out.text.slice(open.at).trim()) out.selections.push({ start: open.at, end: at, open: open.raw });
      open = null;
    } else if (part.startsWith("{q")) {
      if (open) out.unbalanced = true;
      open = { at, raw: part };
    } else {
      out.tokens.push({ at, raw: part });
      if (part === "{nobr}") nobrAt = at;
      if (part === "{/nobr}" && nobrAt >= 0) {
        out.nobr.push({ start: nobrAt, end: at });
        nobrAt = -1;
      }
    }
  });
  if (open) out.unbalanced = true;
  return out;
}

function rawOf(lines: string[], r: PassageRange): string {
  return lines.slice(r.start, r.end + 1).map(contentOf).join("\n");
}

export function listQuotePassages(body: string): QuotePassage[] {
  const lines = toLines(body);
  return passageRanges(lines).map((r, index) => {
    const p = parsePassage(rawOf(lines, r));
    let at = -1;
    const breaks = p.text.split("\n").map((t) => (at += t.length + 1));
    return {
      index,
      text: p.text,
      selections: p.selections.map(({ start, end }) => ({ start, end })),
      nobr: p.nobr,
      dropped: breaks.filter((_, i) => lines[r.start + i] === ">" && i < r.end - r.start),
      unbalanced: p.unbalanced,
    };
  });
}

/**
 * 名言集のカードに出る文。サイトは `^>\s?` で引用の印を外すので、`>` だけの行はその改行ごと消え、
 * 段落の間の空行が詰まる (`> ` のように空白があれば残る)
 */
export function cardText({ text, dropped }: Pick<QuotePassage, "text" | "dropped">, { start, end }: TextRange): string {
  return Array.from({ length: end - start }, (_, i) => (dropped.includes(start + i) ? "" : text[start + i])).join("").trim();
}

type PassageText = Pick<QuotePassage, "text" | "nobr">;

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });
/** 引用ごとの切れ目。1 回描くのに文の数だけ聞かれるので、毎回切り直すと長い引用で重い */
const breaksCache = new Map<string, number[]>();

/** 文字の切れ目 (絵文字・結合文字の途中を含まない) */
function graphemeBreaks(text: string): number[] {
  let breaks = breaksCache.get(text);
  if (!breaks) {
    breaks = [...Array.from(segmenter.segment(text), (s) => s.index), text.length];
    if (breaksCache.size >= 50) breaksCache.clear();
    breaksCache.set(text, breaks);
  }
  return breaks;
}

/**
 * なぞった・押した範囲を、名言集に載せられる形に整える。絵文字の途中で切らず、前後の空白と改行を落とす。
 * 文字が残らなければ null
 */
export function normalizeRange({ text, nobr }: PassageText, range: TextRange): TextRange | null {
  const clamp = (n: number) => Math.max(0, Math.min(n, text.length));
  if (!(clamp(range.start) < clamp(range.end))) return null;
  const breaks = graphemeBreaks(text);
  let start = breaks[breaks.findIndex((b) => b > clamp(range.start)) - 1];
  let end = breaks.find((b) => b >= clamp(range.end))!;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (end <= start) return null;
  for (const n of nobr) {
    if (n.start < start && start < n.end) start = n.start;
    if (n.start < end && end < n.end) end = n.end;
  }
  return { start, end };
}

/**
 * 範囲の端を 1 文字ずつ動かす。空白・改行は飛ばす (止まると、押しても変わらないように見える)。
 * それ以上動かせなければ同じ範囲を返す
 */
export function moveEdge(passage: PassageText, range: TextRange, edge: "start" | "end", dir: -1 | 1): TextRange {
  const breaks = graphemeBreaks(passage.text);
  for (let i = breaks.indexOf(range[edge]) + dir; i >= 0 && i < breaks.length; i += dir) {
    const next = normalizeRange(passage, { ...range, [edge]: breaks[i] });
    if (!next) return range;
    if (!sameRange(next, range)) return next;
  }
  return range;
}

export function sameRange(a: TextRange, b: TextRange): boolean {
  return a.start === b.start && a.end === b.end;
}

export function sameSelections(a: readonly TextRange[], b: readonly TextRange[]): boolean {
  return a.length === b.length && a.every((s, i) => sameRange(s, b[i]));
}

export function removeSelection(selections: readonly TextRange[], range: TextRange): TextRange[] {
  return selections.filter((s) => !sameRange(s, range));
}

/**
 * 選んだ範囲を足す。`replace` はその範囲に直す前の選択。
 * 重なるものは 1 つにまとめる。隣り合うだけならまとめない (別のカードになる)
 */
export function addSelection(selections: readonly TextRange[], range: TextRange, replace?: TextRange | null): TextRange[] {
  const merged = { start: range.start, end: range.end };
  const rest: TextRange[] = [];
  for (const s of replace ? removeSelection(selections, replace) : selections) {
    if (s.start < merged.end && s.end > merged.start) {
      merged.start = Math.min(merged.start, s.start);
      merged.end = Math.max(merged.end, s.end);
    } else rest.push(s);
  }
  return [...rest, merged].sort((a, b) => a.start - b.start);
}

/** 1 行の中の 1 文。文の終わりの記号に続く閉じかっこ・空白・絵文字までを含める */
const SENTENCE_RE =
  /[^。！？!?\n]*(?:[。！？!?]+[」』）)】]*(?:[^\S\n]|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{RI}|\p{M}|\p{Cf})*)?/gu;

/** 押して選ぶときの単位。改行と文の終わりで切る (ブログは句点の無い行が多い) */
export function sentenceRanges(passage: PassageText): TextRange[] {
  const out: TextRange[] = [];
  for (const m of passage.text.matchAll(SENTENCE_RE)) {
    const r = m[0] ? normalizeRange(passage, { start: m.index, end: m.index + m[0].length }) : null;
    const last = out.at(-1);
    // {nobr} が文の切れ目をまたぐと広がって重なる。そのときは 1 つの文として扱う
    if (r && last && r.start < last.end) last.end = Math.max(last.end, r.end);
    else if (r) out.push(r);
  }
  return out;
}

/** `{q}` を付け直したブロックの本文 */
function writePassage(p: ParsedPassage, selections: MarkedRange[]): string {
  const points = [...new Set([0, p.text.length, ...p.tokens.map((t) => t.at), ...selections.flatMap((s) => [s.start, s.end])])];
  points.sort((a, b) => a - b);
  return points
    .map((at, i) => {
      const here = p.tokens.filter((t) => t.at === at).map((t) => t.raw);
      // {nobr} の組の外側に付ける: 閉じは {/nobr} の後ろ、開きは {nobr} の前
      const closeAt = here.lastIndexOf("{/nobr}") + 1;
      const nobrOpen = here.indexOf("{nobr}");
      const openAt = Math.max(closeAt, nobrOpen < 0 ? here.length : nobrOpen);
      return [
        ...here.slice(0, closeAt),
        selections.some((s) => s.end === at) ? "{/q}" : "",
        ...here.slice(closeAt, openAt),
        selections.find((s) => s.start === at)?.open ?? "",
        ...here.slice(openAt),
        p.text.slice(at, points[i + 1] ?? at),
      ].join("");
    })
    .join("");
}

/**
 * ブロックの「名言集に載せる所」を `next` に置き換えた本文を返す。本文の文字は変えない。
 * 前からある選択 (範囲が同じもの) は `id` も含めてそのまま残し、直した・まとめたものは元の `id` を引き継ぐ。
 *
 * 画面に出したもの (`expected`) と今の本文が違う・ブロックが無い・マーカーが閉じていない・範囲がおかしい
 * ときは null。もうその状態なら本文をそのまま返す
 */
export function setPassageSelections(
  body: string,
  index: number,
  next: readonly TextRange[],
  expected: { text: string; selections: readonly TextRange[] }
): string | null {
  const lines = toLines(body);
  const block = passageRanges(lines)[index];
  if (!block) return null;
  const p = parsePassage(rawOf(lines, block));
  if (p.unbalanced || p.text !== expected.text || !sameSelections(p.selections, expected.selections)) return null;
  if (sameSelections(p.selections, next)) return body;

  const out: MarkedRange[] = [];
  const keptAs = (r: TextRange) => p.selections.find((s) => sameRange(s, r));
  // id は 1 つの選択だけが持つ (同じ id を 2 つ作らない)。変えていない選択のものは渡さない
  const free = p.selections.filter((s) => s.open !== "{q}" && !next.some((n) => sameRange(n, s)));
  for (const n of next) {
    const kept = keptAs(n);
    const r = kept ?? normalizeRange(p, n);
    if (!r || r.start < (out.at(-1)?.end ?? 0)) return null;
    let open = kept?.open;
    if (!open) {
      const from = free.findIndex((s) => s.start < r.end && s.end > r.start);
      open = from < 0 ? "{q}" : free.splice(from, 1)[0].open;
    }
    out.push({ start: r.start, end: r.end, open });
  }
  writePassage(p, out)
    .split("\n")
    .forEach((content, i) => {
      const at = block.start + i;
      lines[at] = lines[at].match(QUOTE_LINE_RE)![1] + content;
    });
  return lines.join("\n");
}

/** サイトの `extractQuotes` と同じ拾い方で、名言集に載る件数 (空の `{q}{/q}` は数えない) */
export function countSiteQuotes(body: string): number {
  const clean = body.replace(/^>\s?/gm, "");
  return [...clean.matchAll(SITE_QUOTE_RE)].filter((m) => m[2].trim().length > 0).length;
}
