import type { TalkCopy } from "@/lib/article-workflow/talk-copy";
import { hitokotoFromAi } from "@/lib/articles/hitokoto";
import { footnoteRe, formatFootnoteTime, parseFootnoteTime } from "@/lib/articles/footnotes";

/**
 * 作業台の本文への提案 (docs/fitan-pane-design.md の 2「作業台」・11)。画面とサーバーで共有する純粋関数。
 *
 * 本文に入れるのは人で、ここは「何を・どこに」を決めるだけ。脚注の番号は 2 種類ある:
 * - `^[E3]` … 書き直す行に元からあった番号。そのまま残す
 * - `^[1]` … `sources` の番号。入れるときに画面が記事の番号に直す (`AssistAdapter.resolve`。出典が無ければ作る)
 */
export interface ProposalSource {
  no: number;
  /** null = ネットのページ (`webId` と `url` がある) */
  assetId: string | null;
  webId?: string;
  label: string;
  /** 動画の時刻 (秒)。字幕にある時刻だけ */
  at?: number;
  /** その時刻から見る URL。ネットのページなら、そのページ */
  url?: string | null;
}

export type ProposalState = "open" | "inserted" | "skipped";

export interface Proposal {
  n: number;
  kind: "replace" | "insert";
  /** 頼んだときの行 (1 始まり)。insert はこの行の後 (0 = 先頭) */
  line: number;
  /** replace: 書き直す行の、頼んだときの中身 */
  original: string;
  /** insert: 直前の行の、頼んだときの中身。"" = 本文の先頭、null = 本文が空だった */
  anchor: string | null;
  text: string;
  sources: ProposalSource[];
  /** 人に確かめてほしいこと */
  check: string | null;
  /** 残ったトークの写し。null は確かめられなかった。空でなければ本文に入れられない */
  copies: TalkCopy[] | null;
  state: ProposalState;
  /** 本文に入れた文 (番号を直した後。書き直しでは前後に足した空行も含む)。元に戻すときと、続けて入れる場所を決めるのに使う */
  applied?: string;
}

export interface ProposalSet {
  dossierId: string;
  /** null = 記事がまだ無いとき */
  articleId: string | null;
  items: Proposal[];
  /** タグ・時期の案。記事がまだ無いときだけ */
  meta?: ProposalMeta;
}

/** 記事を作るとき (最初の保存) に付けるもの。本文には入らない */
export interface ProposalMeta {
  tags: string[];
  /** YYYY-MM-DD */
  date: string | null;
  /** 「2026年7月」「2025年9月頃」 */
  dateDisplay: string | null;
  /** 言葉 (状況つき) だけ。実際の発言の表記 */
  title: string | null;
  /** スナップだけ。"" = なし。無い = 案が無い */
  hitokoto?: string;
}

/** 作業台がいま持っているもの (ひとことは「まだ書いていない」もある) */
export type StudioMeta = Omit<ProposalMeta, "hitokoto"> & { hitokoto?: string | null };

const META_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** AI の出したタグ・時期を確かめる。既存のタグに無いものは落とし、何も残らなければ null */
export function checkMeta(raw: { tags?: string[]; date?: string | null; dateDisplay?: string | null; title?: string | null; hitokoto?: string | null }, vocabulary: readonly string[], withTitle: boolean, withHitokoto = false): ProposalMeta | null {
  const known = new Set(vocabulary);
  const line = (s: string | null | undefined, max: number) => {
    const t = s?.replace(/\s+/g, " ").trim();
    return t && t.length <= max ? t : null;
  };
  const [y, m, d] = (raw.date && META_DATE.test(raw.date) ? raw.date : "").split("-").map(Number);
  const date = d && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() ? raw.date! : null;
  const hitokoto = withHitokoto ? hitokotoFromAi(raw.hitokoto) : null;
  const meta: ProposalMeta = {
    tags: [...new Set((raw.tags ?? []).map((t) => t.trim()).filter((t) => known.has(t)))].slice(0, 6),
    date,
    dateDisplay: line(raw.dateDisplay, 40),
    title: withTitle ? line(raw.title, 100) : null,
    ...(hitokoto === null ? {} : { hitokoto }),
  };
  return meta.tags.length || meta.date || meta.dateDisplay || meta.title || hitokoto !== null ? meta : null;
}

/** 案 `a` が、もう付けてあるもの `b` と同じか。ひとことの無い案では、ひとことは比べない */
export const sameMeta = (a: ProposalMeta | null | undefined, b: StudioMeta | null | undefined): boolean =>
  !!a && !!b && (a.hitokoto === undefined || a.hitokoto === b.hitokoto) && a.date === b.date && a.dateDisplay === b.dateDisplay && a.title === b.title && a.tags.join("\n") === b.tags.join("\n");

export const MAX_PROPOSALS = 12;
export const MAX_PROPOSAL_CHARS = 1_500;

/** 本文に入れてよいか (写しが残った・確かめられなかった案は入れられない) */
export const isInsertable = (p: Proposal) => p.copies !== null && p.copies.length === 0;

/** 同じ番号の案は、後から出したものが前のものに代わる。番号の順に返す */
export function latestProposals(sets: readonly ProposalSet[]): Proposal[] {
  return [...new Map(sets.flatMap((s) => s.items.map((p) => [p.n, p] as const))).values()].sort((a, b) => a.n - b.n);
}

/** いま開いている本文に出してよい案か (企画が同じで、記事がまだ無いときの案か、その記事の案) */
export const isForEditor = (set: Pick<ProposalSet, "dossierId" | "articleId">, editor: { dossierId: string; articleId: string | null }) =>
  set.dossierId === editor.dossierId && (set.articleId === null || set.articleId === editor.articleId);

// ------------------------------------------------------------
// AI の書いた案を確かめる
// ------------------------------------------------------------

export interface EditInput {
  /** replace: from〜to 行を書き直す / insert: after 行の後に足す */
  from?: number;
  to?: number;
  after?: number;
  text: string;
  check?: string;
}

export interface EditContext {
  lines: readonly string[];
  /** 本文の番号 → アセット (アセットでない出典・渡せない出典は null) */
  citations: ReadonlyMap<number, string | null>;
  /** この会話で中身を開いたか */
  isOpened(assetId: string): boolean;
  label(assetId: string): string;
  /** 字幕にある時刻 (秒) と、その時刻から見る URL */
  moments(assetId: string): ReadonlyMap<number, string> | undefined;
  /** この会話で見つけたネットのページ */
  page(webId: string): { url: string; title: string; quotes: readonly string[] } | undefined;
  /** 実在する記事の題名 */
  titles: ReadonlySet<string>;
}

/** `^[3]` `^[3@12:34]` `^[asset:ID]` `^[asset:ID@12:34]` (秒だけの @754 も受ける) `^[web:ID]` */
const AI_MARK = /\^\[(?:(\d+)|asset:([A-Za-z0-9_-]{1,64})|web:([A-Za-z0-9]{1,20}))(?:@([\d:]+))?\]/g;
const WIKILINK = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
/** 機械が組む行 (表・埋め込み・場所のカード・画像) */
const MACHINE = /^\s*(?:\||<|\{\{|!\[)/;
const BULLET = /^\s*(?:[-*+]|\d+\.)\s/;
/** 字幕の行の始まりから、この秒数までのずれは寄せる */
const SNAP_SEC = 5;

export const isBlank = (s: string) => s.trim() === "";
export const bodyLines = (body: string) => (isBlank(body) ? [] : body.replace(/\r\n?/g, "\n").split("\n"));

type Checked = { ok: true; value: Omit<Proposal, "n" | "copies" | "state"> } | { ok: false; error: string };

export function checkEdit(e: EditInput, ctx: EditContext): Checked {
  const bad = (error: string): Checked => ({ ok: false, error });
  const total = ctx.lines.length;
  const replacing = e.from !== undefined;
  let line: number;
  let original = "";
  let anchor: string | null = null;

  if (replacing) {
    const from = e.from!;
    const to = e.to ?? from;
    if (from < 1 || to < from || to > total) return bad(`${from}〜${to} 行目はありません (本文は ${total} 行)`);
    const target = ctx.lines.slice(from - 1, to);
    if (target.some((l) => MACHINE.test(l))) return bad(`${from}〜${to} 行目には機械が作る表や埋め込みがあるので書き直せません`);
    if (target.every(isBlank)) return bad(`${from} 行目は空の行です。足すなら after を使ってください`);
    line = from;
    original = target.join("\n");
  } else {
    line = e.after ?? total;
    if (line < 0 || line > total) return bad(`${line} 行目はありません (本文は ${total} 行)`);
    if (total > 0) {
      if (MACHINE.test(ctx.lines[line - 1] ?? "") && MACHINE.test(ctx.lines[line] ?? "")) return bad("機械が作る表や埋め込みの途中には足せません");
      while (line > 0 && isBlank(ctx.lines[line - 1])) line--;
      anchor = line === 0 ? "" : ctx.lines[line - 1];
    }
  }

  const raw = e.text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "");
  if (!raw) return bad("text が空です");
  if (raw.length > MAX_PROPOSAL_CHARS) return bad(`1 つの提案は ${MAX_PROPOSAL_CHARS} 字までです。段落ごとに分けてください`);
  const known = `${original}\n${ctx.lines.join("\n")}`;
  if (raw.split("\n").some((l) => MACHINE.test(l) && !original.includes(l.trim()))) return bad("表・HTML・画像・{{…}} は書けません");
  for (const url of raw.match(/https?:\/\/[^\s)\]」]+/g) ?? []) if (!known.includes(url)) return bad("本文に無い URL は書けません");

  const kept = new Set([...original.matchAll(footnoteRe())].map((m) => m[0]));
  const sources: ProposalSource[] = [];
  const errors: string[] = [];
  const cite = (assetId: string, at: string | undefined, mark: string): string => {
    if (!ctx.isOpened(assetId)) {
      errors.push(`${mark} の素材は、この会話でまだ中身を開いていません。先に read_asset か read_captions で読むか、出典から外してください`);
      return "";
    }
    let sec: number | undefined;
    let url: string | null = null;
    if (at !== undefined) {
      const want = /^\d+$/.test(at) ? Number(at) : parseFootnoteTime(at);
      const near = want === null ? undefined : nearestMoment(ctx.moments(assetId), want);
      if (!near) {
        errors.push(`${mark} の時刻は字幕にありません。search_captions か read_captions の結果にある時刻だけを使ってください`);
        return "";
      }
      [sec, url] = near;
    }
    const same = sources.find((s) => s.assetId === assetId && s.at === sec);
    if (same) return `^[${same.no}]`;
    const no = sources.length + 1;
    sources.push({ no, assetId, label: ctx.label(assetId), ...(sec === undefined ? {} : { at: sec, url }) });
    return `^[${no}]`;
  };
  const citePage = (webId: string, mark: string): string => {
    const page = ctx.page(webId);
    if (!page) {
      errors.push(`${mark} のページは、この会話で見つけていません。search_web の結果にある ID だけを使ってください`);
      return "";
    }
    const same = sources.find((s) => s.webId === webId);
    if (same) return `^[${same.no}]`;
    const no = sources.length + 1;
    sources.push({ no, assetId: null, webId, label: page.title, url: page.url });
    return `^[${no}]`;
  };
  let text = raw.replace(AI_MARK, (mark, num: string | undefined, assetId: string | undefined, webId: string | undefined, at: string | undefined) => {
    if (webId) return citePage(webId, mark);
    if (assetId) return cite(assetId, at, mark);
    if (kept.has(mark)) return mark.replace("^[", "^[E");
    const target = ctx.citations.get(Number(num));
    if (!target) {
      errors.push(`${mark} は使えません。書き直す行に元からあるもの以外は、中身を開いた素材を ^[asset:ID] で書いてください`);
      return "";
    }
    return cite(target, at, mark);
  });
  if (errors.length) return bad([...new Set(errors)].join(" / "));
  if (/\^\[(?!E?\d+(?:@[\d:]+)?\])/.test(text)) return bad("脚注の書き方が違います。^[asset:ID] か ^[asset:ID@12:34]、ネットのページなら ^[web:ID] で書いてください");
  text = text.replace(WIKILINK, (whole, title: string, label: string | undefined) =>
    known.includes(whole) || ctx.titles.has(title.trim()) ? whole : label?.trim() || title.trim(),
  );

  const marked = markUnsourced(text, original);
  const check = e.check?.trim().slice(0, 200) || (marked.added ? "出典の無い文があります。素材で確かめてください" : null);
  return { ok: true, value: { kind: replacing ? "replace" : "insert", line, original, anchor, text: marked.text, sources, check } };
}

/** ネットのページの文と、この字数以上続けて同じなら断る (固有名詞・住所・日付だけでは届かない長さ) */
export const MAX_SAME_AS_PAGE = 35;
const bare = (s: string) => s.normalize("NFKC").replace(/\^\[[^\]]*\]/g, "").replace(/[\s*`>#「」『』"'、。,.]/g, "").toLowerCase();

/** ページの文を長く写している所。`known` (もとからある本文) にもあれば数えない */
export function copiedFromPage(text: string, quotes: readonly string[], known = ""): string | null {
  const t = bare(text);
  const old = bare(known);
  for (const q of quotes.map(bare)) {
    for (let i = 0; i + MAX_SAME_AS_PAGE <= q.length; i++) {
      const part = q.slice(i, i + MAX_SAME_AS_PAGE);
      if (t.includes(part) && !old.includes(part)) return part;
    }
  }
  return null;
}

/** 本文にある `[[記事]]` の宛先 (題名が実在するかを確かめるため) */
export function wikiTitles(texts: readonly string[]): string[] {
  return [...new Set(texts.flatMap((t) => [...t.matchAll(WIKILINK)].map((m) => m[1].trim())))].slice(0, 50);
}

function nearestMoment(moments: ReadonlyMap<number, string> | undefined, want: number): [number, string] | undefined {
  let best: [number, string] | undefined;
  for (const m of moments ?? []) {
    const d = Math.abs(m[0] - want);
    if (d <= SNAP_SEC && (!best || d < Math.abs(best[0] - want))) best = m;
  }
  return best;
}

const ANY_MARK = /\^\[E?\d+(?:@[\d:]+)?\]/g;
const NEEDS_CHECK = "（要確認）";
/**
 * テンプレートの決まり文句 (「本記事では坂井新奈のブログでの言及をもとにまとめる。」)。事実ではないので出典は要らない。
 * 事実が一緒に入った文 (「餃子を食べ、ブログをもとにまとめる」「泣いたことについてまとめる」) は当てはめない
 */
const ABOUT_ARTICLE = [
  /^(?:本記事では)?[^、]*(?:ブログ|Talk|トーク|動画|配信|番組|雑誌|インタビュー|言及).*をもとにまとめる。?$/,
  /^(?!.*(?:\d[年月日]|たこと))[^、]{1,40}についてまとめる。?$/,
  /^.{0,40}での(?:坂井新奈の)?名言を紹介する。?$/,
];
/** 決まり文句だけの文か */
export const isAboutArticle = (line: string) => (line.match(/[^。]+。?/g) ?? []).some((one) => ABOUT_ARTICLE.some((re) => re.test(one.trim())));
const withoutAbout = (s: string) => s.replace(/[^。]+。?/g, (one) => (ABOUT_ARTICLE.some((re) => re.test(one.trim())) ? "" : one));

/**
 * 出典の付いていない文に「（要確認）」を付ける。AI が付け忘れても、出典の無い事実がそのまま本文に入らないように。
 * 脚注は行の中の、それより前の文をまとめて受ける (`A した。B した^[1]` は 1 つでよい)。脚注の後ろに続く文は別に要る。
 * 見出し・元からそのままの行・下に項目がぶら下がる見出しの項目・どこかに出典のある引用は除く
 */
export function markUnsourced(text: string, original: string): { text: string; added: boolean } {
  const before = new Set(original.replace(footnoteRe(), (m) => m.replace("^[", "^[E")).split("\n").map((l) => l.trim()));
  const lines = text.split("\n");
  let added = false;
  const out = lines.map((l, i) => {
    if (before.has(l.trim())) return l;
    const t = withoutAbout(l).trim();
    if (!t || /^#{1,6}\s/.test(t) || /^[-*_]{3,}$/.test(t) || t.includes("要確認")) return l;
    const next = lines[i + 1] ?? "";
    if (BULLET.test(l) && indent(next) > indent(l) && BULLET.test(next) && !/[。！？]/.test(t)) return l;
    if (t.startsWith(">")) {
      let a = i;
      let b = i;
      while (a > 0 && !isBlank(lines[a - 1])) a--;
      while (b + 1 < lines.length && !isBlank(lines[b + 1])) b++;
      const block = lines.slice(a, b + 1).join("\n");
      if (block.match(ANY_MARK) || i !== b) return l;
    } else {
      const marks = [...l.matchAll(ANY_MARK)];
      const tail = withoutAbout(marks.length ? l.slice(marks.at(-1)!.index + marks.at(-1)![0].length).replace(/^。/, "") : l);
      if (marks.length && tail.replace(/[\s。、．，.!！?？)）」』*]/g, "").length < 6) return l;
    }
    added = true;
    return `${l}${NEEDS_CHECK}`;
  });
  return { text: out.join("\n"), added };
}

const indent = (l: string) => l.length - l.trimStart().length;

/** 前に出した案を、AI の書き方 (`^[3]` / `^[asset:ID@12:34]`) に戻す */
export function toAiText(p: Pick<Proposal, "text" | "sources">): string {
  return p.text.replace(/\^\[(E?)(\d+)(@[\d:]+)?\]/g, (_, e: string, n: string, at: string | undefined) => {
    if (e) return `^[${n}${at ?? ""}]`;
    const s = p.sources.find((x) => x.no === Number(n));
    if (s?.webId) return `^[web:${s.webId}]`;
    return s ? `^[asset:${s.assetId}${s.at === undefined ? "" : `@${formatFootnoteTime(s.at)}`}]` : "";
  });
}

// ------------------------------------------------------------
// 本文のどこに入れるか
// ------------------------------------------------------------

export interface Spot {
  from: number;
  to: number;
  text: string;
}

interface Lines {
  lines: string[];
  start: number[];
}

function index(body: string): Lines {
  const lines = body.split("\n");
  const start: number[] = [];
  let at = 0;
  for (const l of lines) {
    start.push(at);
    at += l.length + 1;
  }
  return { lines, start };
}

const endOf = (b: Lines, i: number) => b.start[i] + b.lines[i].length;

/** かたまりが行のまま残っている所。元の行にあればそこ、動いていて 1 か所だけならそこ。無い・決められなければ -1 */
function findBlock(b: Lines, block: string, hint: number): number {
  const want = block.split("\n");
  const at = (i: number) => i >= 0 && want.every((l, k) => b.lines[i + k] === l);
  if (at(hint)) return hint;
  const found = b.lines.flatMap((_, i) => (at(i) ? [i] : []));
  return found.length === 1 ? found[0] : -1;
}

const blockKind = (l: string) => (BULLET.test(l) ? "bullet" : /^\s*#{1,6}\s/.test(l) ? "heading" : /^\s*>/.test(l) ? "quote" : "text");
/** 書き直しで行の種類が変わるか (出典の無いメモが、出典つきの段落になるときも) */
function changesBlock(original: string, applied: string): boolean {
  if (original.trim() === applied.replace(footnoteRe(), "").trim()) return false;
  const ends = (s: string) => [s.split("\n")[0], s.split("\n").at(-1)!].map(blockKind).join();
  return ends(original) !== ends(applied) || (blockKind(applied) === "text" && !footnoteRe().test(original) && footnoteRe().test(applied));
}
const hasText = (l: string | undefined) => l !== undefined && !isBlank(l);

/**
 * 案を入れる場所。頼んだあとでその行が変わっていたら null (勝手に入れない)。
 * `applied` は番号を直した後の文、`siblings` は同じ会話のほかの案
 */
export function placeProposal(body: string, p: Proposal, applied: string, siblings: readonly Proposal[] = []): Spot | null {
  const b = index(body);
  if (p.kind === "replace") {
    const i = findBlock(b, p.original, p.line - 1);
    if (i < 0) return null;
    // 上の行にほかの案が入って行がずれたあと、同じ行が 2 つあれば、どちらか決められない
    if (siblings.some((s) => s !== p && s.state === "inserted" && s.line < p.line) && findBlock(b, p.original, -1) < 0) return null;
    const j = i + p.original.split("\n").length - 1;
    // メモの行が段落・見出し・引用に変わるときは、隣の行と空行で分ける (引用のすぐ下の文は、引用の続きとして表示される)。
    // 箇条書きの側では足さない (続けて箇条書きになるメモの間が空いてしまう)
    const split = changesBlock(p.original, applied);
    const pre = split && !BULLET.test(applied.split("\n")[0]) && hasText(b.lines[i - 1]) ? "\n" : "";
    const post = split && !BULLET.test(applied.split("\n").at(-1)!) && hasText(b.lines[j + 1]) ? "\n" : "";
    return { from: b.start[i], to: endOf(b, j), text: `${pre}${applied}${post}` };
  }

  const inserted = siblings.filter((s) => s !== p && s.state === "inserted" && s.applied);
  /** 入れた案の最後の行 */
  const lastLineOf = (s: Proposal) => {
    const text = noPadding(s.applied!);
    const i = findBlock(b, text, -1);
    return i < 0 ? -1 : i + text.split("\n").length - 1;
  };
  let base: number;
  if (p.anchor === null) {
    let rest = body;
    for (const s of inserted) rest = rest.replace(s.applied!, () => "");
    if (!isBlank(rest)) return null;
    if (isBlank(body)) return { from: 0, to: body.length, text: applied };
    base = -1;
  } else if (p.anchor === "") base = -1;
  else {
    base = findBlock(b, p.anchor, p.line - 1);
    if (base < 0) {
      // 直前の行を、ほかの案で書き直していた
      const over = inserted.find((s) => s.kind === "replace" && s.line + s.original.split("\n").length - 1 === p.line);
      base = over ? lastLineOf(over) : -1;
      if (base < 0) return null;
    }
  }
  // 同じ場所に足す案は、番号の順に並べる
  for (const s of inserted) if (s.kind === "insert" && (p.anchor === null || (s.line === p.line && s.anchor === p.anchor)) && s.n < p.n) base = Math.max(base, lastLineOf(s));

  const first = applied.split("\n")[0];
  const last = applied.split("\n").at(-1)!;
  const gap = (above: string, below: string) => (BULLET.test(above) && BULLET.test(below) ? "\n" : "\n\n");
  if (base < 0) return { from: 0, to: 0, text: isBlank(body) ? applied : `${applied}${gap(last, b.lines[0])}` };
  const at = endOf(b, base);
  const below = b.lines[base + 1];
  return { from: at, to: at, text: `${gap(b.lines[base], first)}${applied}${below === undefined || isBlank(below) || gap(last, below) === "\n" ? "" : "\n"}` };
}

const noPadding = (s: string) => s.replace(/^\n+|\n+$/g, "");

/** 入れた案を戻す場所。本文のその部分が変わっていたら null。書き直しで足した空行 (`applied` の前後) も一緒に戻す */
export function unplaceProposal(body: string, p: Proposal): Spot | null {
  if (!p.applied) return null;
  const b = index(body);
  let applied = p.applied;
  let i = findBlock(b, applied, -1);
  if (i < 0) i = findBlock(b, (applied = noPadding(applied)), -1);
  if (i < 0) return null;
  const j = i + applied.split("\n").length - 1;
  if (p.kind === "replace") return { from: b.start[i], to: endOf(b, j), text: p.original };
  // 前の空行ごと消す
  let from = b.start[i];
  let to = endOf(b, j);
  if (i > 0) from = endOf(b, i - (i > 1 && isBlank(b.lines[i - 1]) ? 2 : 1));
  else while (to < body.length && body[to] === "\n") to++;
  return { from, to, text: "" };
}

/** 「2 行目を書き直す」 */
export function whereLabel(p: Proposal, total: number): string {
  if (p.kind === "replace") {
    const to = p.line + p.original.split("\n").length - 1;
    return `${p.line === to ? p.line : `${p.line}〜${to}`} 行目を書き直す`;
  }
  if (p.anchor === null) return "本文に書く";
  if (p.line === 0) return "先頭に足す";
  return p.line >= total ? "最後に足す" : `${p.line} 行目の後に足す`;
}

/** 選んだ部分が、本文の何行目から何行目か */
export function selectedLines(v: { body: string; selection: { from: number; to: number } | null }): { from: number; to: number; text: string } | null {
  if (!v.selection || v.selection.to <= v.selection.from) return null;
  const text = v.body.slice(v.selection.from, v.selection.to);
  if (isBlank(text)) return null;
  const lineAt = (pos: number) => v.body.slice(0, pos).split("\n").length;
  const lead = text.length - text.trimStart().length;
  return { from: lineAt(v.selection.from + lead), to: lineAt(v.selection.to - (text.length - text.trimEnd().length)), text: text.trim().slice(0, 2_000) };
}

/** ① ② … (㊿ を超えたら数字) */
export function circled(n: number): string {
  if (n >= 1 && n <= 20) return String.fromCodePoint(0x2460 + n - 1);
  if (n >= 21 && n <= 35) return String.fromCodePoint(0x3251 + n - 21);
  if (n >= 36 && n <= 50) return String.fromCodePoint(0x32b1 + n - 36);
  return `(${n})`;
}

/** まだ決めていない案の、いまの本文での場所 (エディタに印を出す)。足す案は、直前の行。同じ所に出る案は 1 つにまとめる */
export function proposalSpots(body: string, all: readonly Proposal[]): { label: string; kind: Proposal["kind"]; from: number; to: number }[] {
  const spots: { ns: number[]; kind: Proposal["kind"]; from: number; to: number }[] = [];
  for (const p of all) {
    if (p.state !== "open" || !isInsertable(p)) continue;
    const spot = placeProposal(body, p, p.text, all);
    if (!spot) continue;
    const same = spots.find((s) => s.kind === p.kind && s.from === spot.from && s.to === spot.to);
    if (same) same.ns.push(p.n);
    else spots.push({ ns: [p.n], kind: p.kind, from: spot.from, to: spot.to });
  }
  return spots.map(({ ns, ...s }) => ({ ...s, label: `${ns.map(circled).join("")} ${s.kind === "replace" ? "書き直しの案" : "ここに足す案"}` }));
}

/** 行の変わった案を、カーソルのある行の後に入れるとき */
export function placeAtCursor(body: string, pos: number, text: string): Spot {
  if (isBlank(body)) return { from: 0, to: body.length, text };
  const b = index(body);
  const i = b.start.findLastIndex((s) => s <= pos);
  const below = b.lines[i + 1];
  return { from: endOf(b, i), to: endOf(b, i), text: `${isBlank(b.lines[i]) ? "" : "\n\n"}${text}${below === undefined || isBlank(below) ? "" : "\n"}` };
}
