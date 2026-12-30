import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkBreaks from "remark-breaks";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import rehypeKatex from "rehype-katex";
import rehypeStringify from "rehype-stringify";

import { remarkCardLink } from "./remark/cardlink";
import { remarkObsidianCallouts } from "./remark/obsidian-callouts";
import { remarkMeetrailCard } from "./remark/meetrail-card";
import { remarkFigureCaption } from "./remark/figure-caption";
import { remarkQuoteMarkers } from "./remark/quote-markers";
import { remarkMediaBadge } from "./remark/media-badge";
import { remarkFootnoteRefs } from "./remark/footnote-refs";
import { remarkTweets } from "./remark/tweets";
import { remarkWikilinks } from "./remark/wikilinks";
import { remarkTableTrailingNote } from "./remark/table-trailing-note";
import { remarkTableWrapper } from "./remark/table-wrapper";
import { rehypeDropEmptyParagraphs } from "./remark/drop-empty-paragraphs";
import { rehypeCellLists } from "./remark/cell-lists";
import { rehypeDropEmptyIframes } from "./remark/drop-empty-iframes";
import { rehypeSourceRefLinks } from "./remark/source-ref-links";
import { announcementSanitizeSchema, articleSanitizeSchema } from "./sanitize-schema";

/**
 * 記事本文の Markdown を HTML にする。
 *
 * sekai-nina-site (astro.config.mjs) と同じプラグイン構成・同じ順序にしてある。
 * 順序を変えると出力が変わる (例: remarkBreaks を先に通すとコールアウトの
 * ブロック判定が崩れる) ので、公開サイト側を触ったらこちらも合わせること。
 *
 * 自作プラグインは {type:'html'} の生ノードを吐くため、rehype 側で
 * rehype-raw を通さないと素通りしてエスケープされる。
 */
function buildProcessor(
  resolveWikilink: (title: string) => string | undefined,
  sourceUrls: ReadonlySet<string>,
  sourceNos: ReadonlySet<number> | undefined,
  announcement: boolean,
) {
  return unified()
    .use(remarkParse)
    // Astro の markdown は gfm: true が既定。表・打ち消し線・autolink に要る
    .use(remarkGfm)
    // 元の行の文字を見るので、ほかの変換がノードを組み替える前 (公開サイトと同じ所) に置く
    .use(announcement ? [] : [remarkTableTrailingNote])
    .use(remarkMath)
    .use(remarkCardLink)
    // akashic 独自: X の画像記法を埋め込み用 blockquote にする。
    // figureCaption より前に置く。後ろだと画像が先に figure へ畳まれて届かない
    .use(remarkTweets)
    .use(remarkObsidianCallouts)
    // アプリ「ミトレル」の紹介カード。CSS と画像が要るので、/news に載るお知らせでは使わない
    .use(announcement ? [] : [remarkMeetrailCard])
    .use(remarkFigureCaption)
    .use(remarkBreaks)
    .use(remarkQuoteMarkers)
    // 関連メディアの行の頭の【トーク・画像】をアイコンつきの印にする。題名の文字を見て決めるので、
    // ^[n] や [[ ]] を置き換える前 (公開サイトと同じ所) に置く
    .use(announcement ? [] : [remarkMediaBadge])
    // akashic 独自: ^[n] を出典一覧へのアンカーにする
    .use(remarkFootnoteRefs)
    // akashic 独自: [[記事名]] を記事へ、[[4|題名]] を出典へのリンクにする
    .use(remarkWikilinks(resolveWikilink, sourceNos))
    // akashic 独自: 表を横スクロール用のラッパーで包む
    .use(remarkTableWrapper)
    // allowDangerousHtml: 自作プラグインの生 HTML ノードを hast まで運ぶ
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    // rehypeRaw の直後・rehypeKatex の前に置く。記事本文中の生 HTML はここで落とし、
    // KaTeX の生成物 (class が動的で追いきれない) はサニタイズ後に作らせる
    .use(rehypeSanitize, announcement ? announcementSanitizeSchema : articleSanitizeSchema)
    // 許していない URL の iframe は src だけが落ちて残るので、枠ごと外す
    .use(rehypeDropEmptyIframes)
    .use(rehypeKatex)
    // blockquote が段落を割ってできる空段落を落とす
    .use(rehypeDropEmptyParagraphs)
    // akashic 独自: 公開サイトがクライアント JS でしている変換をサーバー側で
    .use(rehypeCellLists)
    .use(rehypeSourceRefLinks(sourceUrls))
    .use(rehypeStringify, { allowDangerousHtml: true });
}

export interface RenderOptions {
  /** 記事タイトル -> shortId。wikilink の解決に使う */
  wikilinks?: Map<string, string>;
  /** 記事の出典の URL。本文中の同じ URL のリンクに ↗ を付ける (公開サイトと同じ) */
  sourceUrls?: Iterable<string | null | undefined>;
  /**
   * 記事の聖地の訪問 (frontmatter の `locations` の形)。cardlink の `place_id:` と突き合わせて
   * ほぼ確定 (`certainty: likely`) の印と理由を出す (#333)。公開サイトでは Astro が frontmatter を渡す
   */
  locations?: { place_id: string; certainty?: string; certainty_note?: string }[];
  /** 記事の出典の番号。渡すと `[[4|題名]]` (数字だけの宛先) を出典 4 へのリンクにする (公開サイトと同じ) */
  sourceNos?: Iterable<number | null | undefined>;
  /**
   * お知らせの本文。HTML がそのまま公開サイトの /news に載り、そこには記事ページの CSS もクライアント JS も
   * 無いので、記事ページに合わせた変換 (種類の印・表の注記・番号で出典を指すリンク) と、地図・中央寄せの許可を外す
   */
  announcement?: boolean;
}

export async function renderArticleBody(
  markdown: string,
  opts: RenderOptions = {},
): Promise<string> {
  const sourceUrls = new Set([...(opts.sourceUrls ?? [])].filter((u): u is string => !!u));
  const sourceNos = opts.sourceNos && !opts.announcement ? new Set([...opts.sourceNos].filter((n): n is number => n != null)) : undefined;
  const processor = buildProcessor((title) => opts.wikilinks?.get(title), sourceUrls, sourceNos, opts.announcement ?? false);
  // remark-cardlink は公開サイトと同じく file.data.astro.frontmatter から locations を読む
  const file = await processor.process({ value: markdown, data: { astro: { frontmatter: { locations: opts.locations ?? [] } } } });
  return String(file);
}
