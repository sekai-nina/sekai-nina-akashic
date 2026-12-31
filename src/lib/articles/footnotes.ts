/**
 * 記事本文の記法を読み解く。
 *
 * - `^[n]` — 脚注。frontmatter の `source[].id` に対応する
 * - `^[n@27:39]` / `^[n@1:02:03]` — 動画の時刻つきの脚注。出典は動画 1 本につき 1 行 (`source[].id` = n) のまま、
 *   本文の脚注がどの時刻を指すかを持つ。記事の下の出典には、本文で使った時刻を並べる
 * - `[[記事タイトル]]` — Obsidian 由来の記事間リンク (実データで 79 記事・142 箇所)
 *
 * 記事を読むときの中心的な作業が「この記述の出典はどれか」「この語は
 * どの記事か」を辿ることなので、どちらもリンクにする。あわせて対応が
 * 壊れている箇所を出す。
 */

/** 脚注の正規表現の元。1 = 番号、2 = 時刻 (`27:39` / `1:02:03`。無ければ undefined) */
export const FOOTNOTE_SOURCE = String.raw`\^\[(\d+)(?:@(\d{1,2}(?::\d{2}){1,2}))?\]`;
/** 本文の `^[n]` / `^[n@27:39]` を拾う (g 付き。呼ぶたびに新しく作る) */
export const footnoteRe = () => new RegExp(FOOTNOTE_SOURCE, "g");
const FOOTNOTE_RE = footnoteRe();
/** 行末の脚注 1 つ (1 = 番号)。行の中身を突き合わせるときに外す */
export const TRAILING_FOOTNOTE = new RegExp(`${FOOTNOTE_SOURCE}\\s*$`);

/** 脚注の時刻 `27:39` / `1:02:03` → 秒。読めなければ null */
export function parseFootnoteTime(text: string | undefined | null): number | null {
  if (!text) return null;
  const parts = text.split(":").map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.slice(1).some((n) => n >= 60)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/** 秒 → 脚注の時刻 (`27:39` / `1:02:03`) */
export function formatFootnoteTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** 脚注の記法 (`^[3]` / `^[3@27:39]`) */
export function footnoteMark(no: number, sec?: number | null): string {
  return sec == null ? `^[${no}]` : `^[${no}@${formatFootnoteTime(sec)}]`;
}

/**
 * 本文で出典ごとに使った時刻 (秒・昇順・重複なし)。記事の下の出典に「▶ 27:39 ▶ 28:24」と並べる。
 * 時刻の無い `^[n]` は数えない
 */
export function footnoteTimesInBody(body: string): Map<number, number[]> {
  const out = new Map<number, Set<number>>();
  for (const m of body.matchAll(footnoteRe())) {
    const sec = parseFootnoteTime(m[2]);
    if (sec == null) continue;
    const no = Number(m[1]);
    if (!out.has(no)) out.set(no, new Set());
    out.get(no)!.add(sec);
  }
  return new Map([...out].map(([no, set]) => [no, [...set].sort((a, b) => a - b)]));
}

/** 時刻を外して `^[n]` に戻す (時刻を読めない出し先へ出すとき) */
export function stripFootnoteTimes(body: string): string {
  return body.replace(footnoteRe(), (_m, n: string) => `^[${n}]`);
}

/**
 * 脚注の番号を付け替える (時刻は残す)。`map` が undefined を返した脚注はそのまま、null なら消す
 */
export function renumberFootnotes(
  text: string,
  map: (no: number) => number | null | undefined,
): string {
  return text.replace(footnoteRe(), (whole, n: string, at: string | undefined) => {
    const to = map(Number(n));
    if (to === undefined) return whole;
    if (to === null) return "";
    return at ? `^[${to}@${at}]` : `^[${to}]`;
  });
}
/** `[[タイトル]]` / `[[タイトル|表示名]]` */
const WIKILINK_RE = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;

/**
 * wikilink の宛先を正規化する。
 *
 * Obsidian は Markdown テーブル内の wikilink で `|` を `\|` にエスケープするので、
 * 宛先の末尾に `\` が残る (実データで 1 記事 4 箇所)。落とさないと実在する
 * 記事に解決できず、偽の「宛先の無い記事リンク」警告になる。
 */
const normalizeTarget = (raw: string) => raw.replace(/\\+$/, "").trim();
/** 本文の記法をまとめて拾う (位置順に処理するため 1 本にする) */
const MARKUP_RE = new RegExp(`${FOOTNOTE_RE.source}|${WIKILINK_RE.source}`, "g");

/** 本文に現れる脚注番号を、出現順・重複なしで返す */
export function footnoteRefsInBody(body: string): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const m of body.matchAll(FOOTNOTE_RE)) {
    const n = Number(m[1]);
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/** 本文に現れる `[[...]]` の中身を出現順・重複なしで返す */
export function wikiLinkTargetsInBody(body: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of body.matchAll(WIKILINK_RE)) {
    const t = normalizeTarget(m[1]);
    if (t === "" || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export type BodySegment =
  | { kind: "text"; text: string }
  /** `at` は時刻つきの脚注の秒 (無ければ null) */
  | { kind: "footnote"; num: number; known: boolean; at: number | null }
  /** 解決できた記事間リンク */
  | { kind: "link"; label: string; shortId: string }
  /** 解決できなかった `[[...]]`。そのまま出す */
  | { kind: "deadLink"; label: string; target: string };

/**
 * 本文を描画用のセグメントに分解する。
 *
 * @param knownFootnotes 対応する出典がある脚注番号
 * @param shortIdByTitle 記事タイトル → shortId
 */
export function parseBodySegments(
  body: string,
  knownFootnotes: Set<number>,
  shortIdByTitle: Map<string, string>,
): BodySegment[] {
  const out: BodySegment[] = [];
  let last = 0;
  for (const m of body.matchAll(MARKUP_RE)) {
    const start = m.index!;
    if (start > last) out.push({ kind: "text", text: body.slice(last, start) });
    last = start + m[0].length;

    const [, footnoteNum, footnoteAt, wikiTarget, wikiLabel] = m;
    if (footnoteNum != null) {
      const num = Number(footnoteNum);
      out.push({ kind: "footnote", num, known: knownFootnotes.has(num), at: parseFootnoteTime(footnoteAt) });
      continue;
    }
    const target = normalizeTarget(wikiTarget ?? "");
    const label = (wikiLabel ?? "").trim() || target;
    const shortId = shortIdByTitle.get(target);
    out.push(shortId ? { kind: "link", label, shortId } : { kind: "deadLink", label, target });
  }
  if (last < body.length) out.push({ kind: "text", text: body.slice(last) });
  return out;
}

export interface FootnoteAudit {
  /** 本文が指しているのに対応する出典が無い番号 */
  missingSources: number[];
  /** 出典はあるのに本文のどこからも参照されていない番号 */
  unreferenced: number[];
  /** `[[3]]` のように数字だけの記事間リンク。脚注 `^[3]` の書き間違いと思われる */
  numericWikiLinks: number[];
  /** 解決できない記事間リンクの宛先 */
  brokenLinks: string[];
}

/** 1 件でも指摘があるか。警告ブロックを出すかどうかの判定を 1 箇所にする */
export function hasFootnoteIssues(audit: FootnoteAudit): boolean {
  return (
    audit.missingSources.length > 0 ||
    audit.unreferenced.length > 0 ||
    audit.numericWikiLinks.length > 0 ||
    audit.brokenLinks.length > 0
  );
}

/**
 * 本文と出典・記事間リンクの対応を突き合わせる。
 *
 * 「未参照の出典」は 2 つの場合を分ける必要がある:
 *
 * - **本文に脚注が 1 つも無い記事** — 記事全体がその出典から来ている形
 *   (quote 記事はほぼこれ。実測で quote 67 本中 57 本)。正常なので出さない
 * - 脚注を使っているのに一部の出典だけ引用されていない — 本物の取りこぼし
 *
 * 出典に番号が振られていないもの (`sourceNo` が null) は akashic 側で足した
 * 紐づけなので、本文から参照されていなくても異常ではない。
 */
export function auditFootnotes(
  body: string,
  sourceNumbers: (number | null)[],
  knownTitles?: Set<string>,
): FootnoteAudit {
  const numbered = sourceNumbers.filter((n): n is number => n != null);
  const known = new Set(numbered);
  const refs = footnoteRefsInBody(body);
  const refSet = new Set(refs);

  const targets = wikiLinkTargetsInBody(body);
  // `[[3]]` は脚注 `^[3]` の書き間違い。実データで 1 記事 6 箇所あり、
  // その記事の「未参照の出典」の正体がこれだった
  const numericWikiLinks = targets.filter((t) => /^\d+$/.test(t)).map(Number);
  const numericSet = new Set(numericWikiLinks);

  return {
    missingSources: refs.filter((n) => !known.has(n)),
    unreferenced:
      refs.length === 0 && numericWikiLinks.length === 0
        ? []
        : [...new Set(numbered)]
            .filter((n) => !refSet.has(n) && !numericSet.has(n))
            .sort((a, b) => a - b),
    numericWikiLinks,
    brokenLinks: knownTitles
      ? targets.filter((t) => !/^\d+$/.test(t) && !knownTitles.has(t))
      : [],
  };
}

/**
 * 脚注 `^[n]` を含む段落を、読める文にして返す。
 *
 * アセット詳細の「記事での参照」で使う (#41): そのアセットを出典にしている記述が
 * 記事のどこかを、記事を開かずに分かるようにする。段落は空行区切り。
 * 見出し・箇条書き・表の行もそれぞれ 1 段落として扱う (出典は表の中にも付く)。
 *
 * 表示用なので Markdown は軽く剥がすだけ: 脚注マーカー、`[[タイトル|表示]]`、
 * 強調、見出しの `#`、画像、リンクの URL 部分。完全な変換は `render.ts` の仕事
 */
export function paragraphsCiting(body: string, num: number | readonly number[]): string[] {
  const nums = [num].flat();
  if (nums.length === 0) return [];
  // `]` か `@` が続くので `^[1]` が `^[12]` に当たることはない (先読みは不要。付けると `^[1]12月` を落とす)
  const marker = new RegExp(`\\^\\[(?:${nums.join("|")})(?:@[\\d:]+)?\\]`);
  const out: string[] = [];
  // 取り込み直後の CRLF 本文も 1 段落に潰さない
  for (const block of body.split(/\r?\n[ \t]*\r?\n/)) {
    if (!marker.test(block)) continue;
    const text = stripInlineMarkdown(block);
    if (text) out.push(text);
  }
  return out;
}

function stripInlineMarkdown(block: string): string {
  return (
    block
      // 脚注マーカーと、名言集に載せる印 `{q}`
      .replace(FOOTNOTE_RE, "")
      .replace(/\{\/?q(?:\s[^}]*)?\}/g, "")
      // 画像は残しても読めない
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      // [[タイトル|表示]] → 表示 (無ければタイトル)
      .replace(WIKILINK_RE, (_m, target: string, label?: string) => (label ?? "").trim() || normalizeTarget(target))
      // [表示](url) → 表示
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      // 見出し・引用・箇条書きの行頭記号
      .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+\.[ \t]+)/gm, "")
      // 強調
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2")
      .split("\n")
      // 表: 罫線行 (`|---|:--|` のような行) だけ落とし、セル区切りを空白にする
      .filter((line) => !(/^[ \t]*\|?[-:| \t]+\|?[ \t]*$/.test(line) && line.includes("-")))
      .map((line) => line.replace(/^[ \t]*\|/, "").replace(/\|[ \t]*$/, "").replace(/[ \t]*\|[ \t]*/g, " ").trim())
      .filter((line) => line !== "")
      .join("\n")
  );
}

/**
 * 新しく applied にする行の脚注番号。
 *
 * `max(既存の番号 ∪ 本文が参照している ^[n]) + 1`。本文側も見るのは、出典の無い `^[n]`
 * (宛先の無い脚注) が残っている記事で、新しい出典がその番号に黙って結びつくのを防ぐため
 * (本番では 0 件だが、編集 UI から書けるようになったので起こりうる)。
 * 記事パネルの「出典に追加」(#320) が保存前に番号を予約するのにも使う (クライアントから呼ぶので純粋に保つ)。
 * 番号が 1 つも無ければ 1。
 */
export function nextSourceNo(existing: readonly (number | null)[], body: string): number {
  let max = 0;
  for (const n of existing) if (n != null && n > max) max = n;
  for (const n of footnoteRefsInBody(body)) if (n > max) max = n;
  return max + 1;
}

/**
 * 本文のどこからも参照されていない出典を選ぶ。記事の出典一覧の「本文で使われていません」の印と、
 * それを外す操作の判定に使う (外す側はサーバーで保存済みの本文に対してもう一度これを通す)。
 *
 * **迷ったら「使われている」に倒す。** 誤って外すと公開記事の脚注が宛先を失うので:
 *
 * - 本文に脚注が 1 つも無い記事は何も選ばない (`auditFootnotes` の未参照と同じ。記事全体が
 *   出典から来ている形で、quote 記事はほぼこれ)
 * - 番号の無い行 (`sourceNo` が null) は選ばない。手書きの古い記事は本文にリンクを直接書くので、
 *   番号の有無では使われているか分からない。未反映 (pending) の紐づけは元から外せる
 * - `^[n]` のほか、書き間違いの `[[n]]` と、出典の URL が本文にそのまま書かれているものも参照とみなす
 */
export function unreferencedSourceIds(
  body: string,
  sources: readonly { id: string; sourceNo: number | null; url?: string | null }[],
): string[] {
  const refs = footnoteRefsInBody(body);
  const numeric = wikiLinkTargetsInBody(body).filter((t) => /^\d+$/.test(t)).map(Number);
  if (refs.length === 0 && numeric.length === 0) return [];
  const used = new Set([...refs, ...numeric]);
  return sources
    .filter((s) => s.sourceNo != null && !used.has(s.sourceNo) && !(s.url && s.url.trim() && body.includes(s.url.trim())))
    .map((s) => s.id);
}

/**
 * 行の中の位置 `pos` (0 起点) にある `^[n]` の番号。`^` の前から `]` の直後までを「上」とみなす
 * (打ち終えた直後のカーソルでも拾う)。無ければ null。作業台で素材と出典を光らせるのに使う
 */
/**
 * 行の中の位置 pos が ^[n] の内側 (両端を除く) にあれば、その ^[n] の直後の位置を返す。外なら pos のまま。
 * カーソルが ^[2] の中にあるときに差し込むと ^[2^[3]] と割ってしまうので、差し込む前に外へ出す
 */
export function footnoteSafeInsertPos(line: string, pos: number): number {
  for (const m of line.matchAll(footnoteRe())) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (pos > start && pos < end) return end;
  }
  return pos;
}

export function footnoteNoAt(line: string, pos: number): number | null {
  for (const m of line.matchAll(footnoteRe())) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (pos >= start && pos <= end) return Number(m[1]);
  }
  return null;
}
