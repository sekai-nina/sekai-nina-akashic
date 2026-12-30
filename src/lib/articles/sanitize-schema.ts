import { defaultSchema } from "rehype-sanitize";
import type { Options as SanitizeSchema } from "rehype-sanitize";

/**
 * 記事本文のサニタイズ設定。
 *
 * パイプラインは自作プラグインが `{type:'html'}` の生ノードを吐くため rehype-raw を
 * 通しており、そのままだと **記事 Markdown 中の生 HTML も一緒に通る**。入力が自リポジトリの
 * Markdown だけなら信頼できるが、#46 で外部の AI エージェントが記事を書けるようにすると
 * その前提が崩れる。
 *
 * akashic では XSS の被害が大きい:
 * - Supabase の認証 cookie は `@supabase/ssr` のブラウザクライアントが `document.cookie` で
 *   読む設計なので **httpOnly ではなく、XSS がそのままセッション奪取になる**
 * - 奪取後に読めるのは clearance で保護された Asset 群
 *
 * **適用位置は `rehypeRaw` の直後・`rehypeKatex` の前。** KaTeX は数式から大量の class を
 * 動的に生成するので、それを許可リストで追いかけるのは脆い。サニタイズ済みの
 * `<span class="math math-inline">` を渡してから KaTeX に展開させれば、生成物は
 * 自前のコード由来なのでサニタイズ不要になる。
 *
 * 許可リストに漏れがあると**表示が壊れる**ので、変更したら全記事のレンダリング検証を回すこと。
 */

/** 自作プラグインと remark-math が付ける class */
const ALLOWED_CLASSES = [
  // cardlink.ts
  "cardlink", "cardlink-content", "cardlink-image", "cardlink-meta",
  "cardlink-title", "cardlink-description", "cardlink-host", "cardlink-favicon",
  "cardlink-map", "cardlink-tile", "cardlink-pin", "cardlink-map-credit",
  "cardlink-group", "cardlink-certainty", "cardlink-certainty-note",
  // figure-caption.ts
  "article-figure", "figure-caption",
  // footnote-refs.ts
  "footnote-ref", "footnote-link",
  // obsidian-callouts.ts (callout-<type> は動的なので個別に足す)
  "callout", "callout-content", "callout-title",
  // 折りたたみ形式 (> [!note]- のように - が付くもの)
  "callout-toggle", "callout-toggle-title", "callout-toggle-content",
  "callout-note", "callout-tip", "callout-info", "callout-warning", "callout-danger",
  "callout-success", "callout-question", "callout-quote", "callout-example",
  "callout-abstract", "callout-todo", "callout-failure", "callout-bug",
  // media-badge.ts
  "media-item", "media-item--image", "media-item--video", "media-item--audio", "media-item--text",
  "media-badge", "media-badge--image", "media-badge--video", "media-badge--audio", "media-badge--text",
  // meetrail-card.ts
  "meetrail-card", "meetrail-head", "meetrail-icon", "meetrail-name", "meetrail-lead", "meetrail-nobr",
  "meetrail-shots", "meetrail-links", "meetrail-link",
  // table-trailing-note.ts
  "table-note",
  // table-wrapper.ts
  "table-wrapper",
  // tweets.ts
  "twitter-tweet",
  // wikilinks.ts
  "wikilink", "wikilink-missing", "internal-link", "broken-link", "source-ref-link",
  // remark-math → rehype-katex の受け渡し用マーカー
  "math", "math-inline", "math-display",
];

/**
 * class の許可ルール。
 *
 * `defaultSchema` は `attributes["*"]` に className を含めず、代わりに
 * `attributes.a` に `["className", "data-footnote-backref"]` という**タグ固有の制限**を
 * 持つ。タグ固有の指定があるとそちらが優先されるため、`*` 側でいくら許可しても
 * `<a class="wikilink">` は `class=""` に潰される。className を使うタグには
 * 明示的にこのルールを入れること。
 */
const CLASS_RULE: [string, ...string[]] = [
  "className",
  ...ALLOWED_CLASSES,
  "data-footnote-backref", // defaultSchema.attributes.a が元から許可しているもの
];

/**
 * cardlink.ts の地図サムネイルがタイルを並べる位置。style はこの形 (px の left / top だけ) しか通さない。
 * 任意の CSS を許すと記事の生 HTML から画面を覆う要素などを作れてしまうため
 */
const TILE_POSITION_STYLE = /^left:-?\d{1,4}px;top:-?\d{1,4}px$/;

/**
 * 記事に貼ってある Google マップの埋め込みの URL。この 2 つの形だけを通す。
 * 「地図を埋め込む」で出る `/maps/embed?pb=…` と、場所を直に書いた `/maps?q=…&output=embed`。
 * どちらも末尾まで照らす (途中までだと `/maps/embed/../../url?q=…` のような別のページを開ける)
 */
const GOOGLE_MAPS_EMBED = [
  /^https:\/\/www\.google\.com\/maps\/embed\?pb=[\w!.%:+~*-]+$/,
  /^https:\/\/maps\.google\.com\/maps\?q=[\w.,%+-]+(?:&z=\d{1,2})?&output=embed$/,
];

/** 直接書いた中央寄せ (`<div style="text-align: center;">`)。ほかの指定が混ざったものは通さない */
const CENTER_STYLE = /^text-align: ?center;?$/;

/** defaultSchema 由来の className ルールを外す (CLASS_RULE で置き換えるため) */
function withoutClassRule(attrs: readonly unknown[] | undefined): unknown[] {
  return (attrs ?? []).filter((x) => !(Array.isArray(x) && x[0] === "className"));
}

/** お知らせの本文用。HTML がそのまま公開サイトの /news に載るので、地図と中央寄せは通さない */
export const announcementSanitizeSchema: SanitizeSchema = {
  ...defaultSchema,

  // href / src で許可するプロトコル。remark-rehype はプロトコル検査をしないため、
  // これが無いと `[click](javascript:alert(1))` がそのまま href に載る
  protocols: {
    ...defaultSchema.protocols,
    href: ["http", "https", "mailto"],
    src: ["http", "https"],
  },

  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    "details",   // コールアウトの折りたたみ
    "summary",
    "figure",    // 図と説明
    "figcaption",
    // media-badge.ts のアイコン。形を描く要素だけ (リンク・スクリプト・外部の読み込みを持てるものは入れない)
    "svg",
    "path",
    "rect",
    "circle",
  ],

  attributes: {
    ...defaultSchema.attributes,
    "*": [...withoutClassRule(defaultSchema.attributes?.["*"]), CLASS_RULE],
    a: [
      ...withoutClassRule(defaultSchema.attributes?.a),
      CLASS_RULE,
      "target",
      "rel",
      "title",
      "dataSourceNo", // footnote-refs.ts と wikilinks.ts が出典番号を持たせる
      "dataAt", // footnote-refs.ts: 時刻つきの脚注 (^[n@27:39]) の秒
    ],
    img: [...withoutClassRule(defaultSchema.attributes?.img), CLASS_RULE, "loading", ["style", TILE_POSITION_STYLE]],
    details: [CLASS_RULE, "open"],
    span: [CLASS_RULE, "title"],
    div: [...withoutClassRule(defaultSchema.attributes?.div), CLASS_RULE],
    blockquote: [...withoutClassRule(defaultSchema.attributes?.blockquote), CLASS_RULE, "cite"],
    figure: [CLASS_RULE],
    figcaption: [CLASS_RULE],
    sup: [CLASS_RULE],
    li: [[...CLASS_RULE, "task-list-item"]], // task-list-item は defaultSchema が元から許可しているもの
    svg: ["viewBox", "ariaHidden", "focusable"],
    path: ["d", ["fill", "currentColor"]],
    rect: ["x", "y", "rx"],
    circle: ["cx", "cy", "r"],
    table: [...withoutClassRule(defaultSchema.attributes?.table), CLASS_RULE],
  } as SanitizeSchema["attributes"],
};

/** 記事のプレビュー用。上に、Google マップの埋め込みと中央寄せを足したもの */
export const articleSanitizeSchema: SanitizeSchema = {
  ...announcementSanitizeSchema,
  tagNames: [...(announcementSanitizeSchema.tagNames ?? []), "iframe"],
  attributes: {
    ...announcementSanitizeSchema.attributes,
    div: [...(announcementSanitizeSchema.attributes?.div ?? []), ["style", CENTER_STYLE]],
    // referrerpolicy は通さない。記事に貼ってある値だと、開いている akashic の画面の URL が Google に渡る
    // (地図の見え方は変わらない)。width / height は全要素に許しているもの
    iframe: [["src", ...GOOGLE_MAPS_EMBED], ["style", /^border: ?0;?$/], "allowFullScreen", ["loading", "lazy"]],
  },
};

export { ALLOWED_CLASSES };
