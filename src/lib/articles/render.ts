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
import { remarkFigureCaption } from "./remark/figure-caption";
import { remarkQuoteMarkers } from "./remark/quote-markers";
import { remarkMediaBadge } from "./remark/media-badge";
import { remarkFootnoteRefs } from "./remark/footnote-refs";
import { remarkTweets } from "./remark/tweets";
import { remarkWikilinks } from "./remark/wikilinks";
import { remarkTableWrapper } from "./remark/table-wrapper";
import { rehypeDropEmptyParagraphs } from "./remark/drop-empty-paragraphs";
import { rehypeCellLists } from "./remark/cell-lists";
import { rehypeSourceRefLinks } from "./remark/source-ref-links";
import { articleSanitizeSchema } from "./sanitize-schema";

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
  mediaBadges: boolean,
) {
  return unified()
    .use(remarkParse)
    // Astro の markdown は gfm: true が既定。表・打ち消し線・autolink に要る
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkCardLink)
    // akashic 独自: X の画像記法を埋め込み用 blockquote にする。
    // figureCaption より前に置く。後ろだと画像が先に figure へ畳まれて届かない
    .use(remarkTweets)
    .use(remarkObsidianCallouts)
    .use(remarkFigureCaption)
    .use(remarkBreaks)
    .use(remarkQuoteMarkers)
    // 関連メディアの行の頭の【トーク・画像】をアイコンつきの印にする。題名の文字を見て決めるので、
    // ^[n] や [[ ]] を置き換える前 (公開サイトと同じ所) に置く
    .use(mediaBadges ? [remarkMediaBadge] : [])
    // akashic 独自: ^[n] を出典一覧へのアンカーにする
    .use(remarkFootnoteRefs)
    // akashic 独自: [[記事名]] を記事へのリンクにする
    .use(remarkWikilinks(resolveWikilink))
    // akashic 独自: 表を横スクロール用のラッパーで包む
    .use(remarkTableWrapper)
    // allowDangerousHtml: 自作プラグインの生 HTML ノードを hast まで運ぶ
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    // rehypeRaw の直後・rehypeKatex の前に置く。記事本文中の生 HTML はここで落とし、
    // KaTeX の生成物 (class が動的で追いきれない) はサニタイズ後に作らせる
    .use(rehypeSanitize, articleSanitizeSchema)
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
  /**
   * 関連メディアの種類の印 (既定で付ける)。お知らせは false: HTML がそのまま公開サイトの /news に載り、
   * そこには印の CSS が無い (アイコンが大きく出てしまう)
   */
  mediaBadges?: boolean;
}

export async function renderArticleBody(
  markdown: string,
  opts: RenderOptions = {},
): Promise<string> {
  const sourceUrls = new Set([...(opts.sourceUrls ?? [])].filter((u): u is string => !!u));
  const processor = buildProcessor((title) => opts.wikilinks?.get(title), sourceUrls, opts.mediaBadges ?? true);
  // remark-cardlink は公開サイトと同じく file.data.astro.frontmatter から locations を読む
  const file = await processor.process({ value: markdown, data: { astro: { frontmatter: { locations: opts.locations ?? [] } } } });
  return String(file);
}
