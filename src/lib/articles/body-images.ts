/**
 * 本文の中の画像 (`![説明](URL)` だけの行と、次の行の `*説明*`)。DB にも画面にも触らない純粋関数。
 *
 * 公開サイトは、この 2 行を 1 つの図 (`figure` + `figcaption`) にする (`remark/figure-caption.ts`)。
 * 続きの行とくっつくと図にならないので、入れる・動かすときは前後に空行を置く。
 */

import { MEETRAIL_URL } from "./remark/meetrail-card";

export interface BodyFigure {
  /** 本文の先頭からの文字数。`![` の行の頭から、説明の行 (無ければ画像の行) の終わりまで */
  from: number;
  to: number;
  url: string;
  alt: string;
  /** 画面に出す説明 (記号のエスケープを外したもの)。無ければ空 */
  caption: string;
}

const IMAGE_LINE = /^!\[((?:\\.|[^\]\\])*)\]\((https?:\/\/[^\s()]+)\)[ \t]*$/;
/** 1 行がまるごと 1 つの斜体 (`**太字**` や `*a* と *b*` は違う) */
const CAPTION_LINE = /^\*(?![\s*])((?:\\.|[^*\\])*(?:\\.|[^*\\\s]))\*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** 画像の書き方で貼る埋め込み (X・TikTok・YouTube)。絵ではない。アプリの紹介カードは `MEETRAIL_URL` */
const EMBED = /^https?:\/\/(?:[\w-]+\.)*(?:x\.com|twitter\.com|tiktok\.com|youtube\.com|youtu\.be)\//;

interface Line {
  from: number;
  to: number;
  text: string;
  /** コードの囲みの中か (囲みの行も) */
  fenced: boolean;
}

function linesOf(body: string): Line[] {
  const lines: Line[] = [];
  let at = 0;
  let fence: string | null = null;
  for (const text of body.split("\n")) {
    const mark = FENCE.exec(text)?.[1];
    const fenced = fence !== null || !!mark;
    if (fence === null) fence = mark ?? null;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && text.trim() === mark) fence = null;
    lines.push({ from: at, to: at + text.length, text, fenced });
    at += text.length + 1;
  }
  return lines;
}

const unescape = (s: string) => s.replace(/\\([*<[\]\\])/g, "$1");

export function findFigures(body: string): BodyFigure[] {
  if (!body.includes("![")) return [];
  const lines = linesOf(body);
  const found: BodyFigure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].fenced ? null : IMAGE_LINE.exec(lines[i].text);
    if (!m || EMBED.test(m[2]) || MEETRAIL_URL.test(m[2])) continue;
    const next = lines[i + 1];
    const caption = next && !next.fenced ? CAPTION_LINE.exec(next.text) : null;
    found.push({ from: lines[i].from, to: caption ? next.to : lines[i].to, url: m[2], alt: unescape(m[1]), caption: caption ? unescape(caption[1]) : "" });
    if (caption) i++;
  }
  return found;
}

/** 説明から、画像の代わりに読まれる文 (alt) を作る。リンクは文字だけにする */
const altOf = (caption: string) => caption.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
const cleanCaption = (s: string) => s.replace(/\s+/g, " ").replace(/^ |[ \\]+$/g, "");

/** 画像 1 枚の Markdown。`alt` を渡さなければ説明と同じにする */
export function figureMarkdown(url: string, caption = "", alt?: string): string {
  const text = cleanCaption(caption);
  const shown = (alt ?? altOf(text)).replace(/\s+/g, " ").replace(/\\/g, "").replace(/[[\]]/g, "\\$&");
  // 説明の中のリンクは残す。`*` と `<` は、斜体の終わりや HTML と読まれないように
  return `![${shown}](${url})${text ? `\n*${text.replace(/[*<]/g, "\\$&")}*` : ""}`;
}

/** 説明を書き換えた図。人が別に付けた alt は残す */
export function withCaption(figure: BodyFigure, caption: string): string {
  const own = figure.alt && figure.alt !== altOf(figure.caption);
  return figureMarkdown(figure.url, caption, own ? figure.alt : undefined);
}

export interface BodyChange {
  from: number;
  to: number;
  insert: string;
}

/**
 * 画像を入れられる、行の切れ目。文の途中・表・コードの囲み・図の中には入れない。
 * `side` は、その行の前 (-1) か後ろ (1) か
 */
export function imageSpot(body: string, pos: number): { pos: number; side: -1 | 1 } {
  const at = Math.max(0, Math.min(pos, body.length));
  const lines = linesOf(body);
  let i = lines.findIndex((l) => at <= l.to);
  const inTable = (l: Line | undefined) => !!l && !l.fenced && /^\s*\|/.test(l.text);
  if (at === lines[i].from && lines[i].text !== "" && !(lines[i].fenced && lines[i - 1]?.fenced) && !(inTable(lines[i]) && inTable(lines[i - 1]))) {
    // 図の説明の行の頭は、図の中
    if (!findFigures(body).some((f) => f.from < at && at <= f.to)) return { pos: at, side: -1 };
  }
  const figure = findFigures(body).find((f) => f.from <= at && at <= f.to);
  if (figure) return { pos: figure.to, side: 1 };
  while (lines[i + 1] && ((lines[i].fenced && lines[i + 1].fenced) || (inTable(lines[i]) && inTable(lines[i + 1])))) i++;
  return { pos: lines[i].to, side: 1 };
}

/** `block` を行の切れ目に、前後 1 行ずつ空けて入れる。`cursor` は入れたあとに続きを書く所 */
export function insertBlock(body: string, spot: { pos: number; side: -1 | 1 }, block: string): { change: BodyChange; cursor: number } {
  let from = spot.pos;
  let to = spot.pos;
  while (from > 0 && body[from - 1] === "\n") from--;
  while (to < body.length && body[to] === "\n") to++;
  // 空行だけのところに入れるときは、前後の空行をまとめる。前の行がある側・後ろの行がある側に 1 行ずつ
  const lead = from > 0 ? "\n\n" : "";
  const insert = `${lead}${block}\n\n`;
  return { change: { from, to, insert }, cursor: from + insert.length };
}

export function removeFigure(body: string, figure: BodyFigure): BodyChange {
  let from = figure.from;
  let to = figure.to;
  while (from > 0 && body[from - 1] === "\n") from--;
  while (to < body.length && body[to] === "\n") to++;
  return { from, to, insert: from > 0 && to < body.length ? "\n\n" : from > 0 ? "\n" : "" };
}

/** 空行・図・見出し・コードの囲みで区切ったかたまり */
function blocksOf(body: string): { from: number; to: number }[] {
  const figures = findFigures(body);
  const blocks: { from: number; to: number }[] = [];
  let open: { from: number; to: number } | null = null;
  let fenced = false;
  for (const l of linesOf(body)) {
    const figure = figures.find((f) => f.from <= l.from && l.to <= f.to);
    if (figure) {
      if (figure.from === l.from) blocks.push({ from: figure.from, to: figure.to });
      open = null;
    } else if (l.fenced) {
      if (fenced && open) open.to = l.to;
      else blocks.push((open = { from: l.from, to: l.to }));
    } else if (l.text.trim() === "") {
      open = null;
    } else if (/^#{1,6}\s/.test(l.text)) {
      blocks.push({ from: l.from, to: l.to });
      open = null;
    } else if (open && !fenced) {
      open.to = l.to;
    } else {
      blocks.push((open = { from: l.from, to: l.to }));
    }
    fenced = l.fenced;
  }
  return blocks;
}

/** 図を、1 つ前 (-1) か後ろ (1) のかたまりと入れ替える。端なら null。`at` は動かしたあとの図の頭 */
export function moveFigure(body: string, figure: BodyFigure, dir: -1 | 1): { change: BodyChange; at: number } | null {
  const blocks = blocksOf(body);
  const i = blocks.findIndex((b) => b.from === figure.from);
  const other = blocks[i + dir];
  if (i === -1 || !other) return null;
  const mine = body.slice(figure.from, figure.to);
  const text = body.slice(other.from, other.to);
  return dir === -1
    ? { change: { from: other.from, to: figure.to, insert: `${mine}\n\n${text}` }, at: other.from }
    : { change: { from: figure.from, to: other.to, insert: `${text}\n\n${mine}` }, at: figure.from + text.length + 2 };
}

/**
 * Akashic が置いた画像 (`articles/` の下) の前後に空行を置く。図のすぐ下に続けて書いた文が、図を壊さないように。
 * 前からある記事の画像には触らない (触っていない記事に差分が出る)
 */
export function spaceFigures(body: string): string {
  let out = body;
  for (const f of findFigures(body).reverse()) {
    if (!placedImageOf(f.url)) continue;
    // 画像で終わる本文の、下の空行。カーソルを置くために付くだけなので、残さない
    if (!body.slice(f.to).trim()) out = out.slice(0, f.to);
    const after = out.slice(f.to);
    const before = out.slice(0, f.from);
    out = (before && !before.endsWith("\n\n") ? `${before.replace(/\n$/, "")}\n\n` : before) + out.slice(f.from, f.to) + (after && !/^\n(\n|$)/.test(after) ? `\n\n${after.replace(/^\n/, "")}` : after);
  }
  return out;
}

/** 記事用に置いた画像の URL か。`asset` は素材からの写し、`device` は端末から上げたもの */
export function placedImageOf(url: string): { kind: "asset"; assetId: string } | { kind: "device" } | null {
  const m = /^https?:\/\/[^/]+(?:\/[\w-]+)*?\/articles\/(?:a\/([\w-]+)\/[\w-]+|u\/[\w-]+)\.webp$/.exec(url);
  return m ? (m[1] ? { kind: "asset", assetId: m[1] } : { kind: "device" }) : null;
}

/** エディタに出す小さい絵 (長い辺 640px) */
export const smallImageUrl = (url: string): string => (placedImageOf(url) ? url.replace(/\.webp$/, "-s.webp") : url);
