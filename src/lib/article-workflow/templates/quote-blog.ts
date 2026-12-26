/**
 * 言葉記事 (名言) のテンプレート (#170)。本人ブログか、記事 (雑誌・Web の記事など) 1 件の抜粋を並べる。
 *
 * `sekai-nina-site/.claude/skills/dossier-to-quote-article/quote_brief.py` の blog モードの移植。
 * 本文はリード 1 文 + ドシエの抜粋を引用ブロックで並べるだけで、AI は要らない。
 * 出典は抜粋のある 1 件だけ。本人ブログは既存の 40 本 (`quote/ブログ「…」.md`) と同じ形にする:
 *
 * - タイトル `坂井新奈ブログ「X」` → `ブログ「X」`
 * - `date` / `date_display` は持たない (既存記事に無い)
 * - `{q}…{/q}` (featured 名言のハイライト) は付けない。あれは人が後から選ぶ
 * - 関連メディアの章は出さない (ブログ画像があっても言葉記事には載せない)
 *
 * ブログ以外 (雑誌のページの OCR・Web の記事の本文など) の抜粋は、出典の題 (誌名・号や記事の題) を
 * 『』で包んでタイトルにする (`『B.L.T. SUMMER CANDY 2026』より`)。同じ出典のページ (画像) は
 * URL ごとに 1 件にまとまる。ほかの形はブログと同じ。
 */

import { TemplateInputError } from "../errors";
import { NO_QUOTES_APPEND_LAYOUT } from "./shared";
import {
  blockquote,
  buildParts,
  classifyMaterials,
  dossierSnapshot,
  isBlogAssetTitle,
  isTalk,
  joinBody,
  numberSources,
  quotedBlogs,
  type ArticleAssetInput,
  type BlogGroup,
  type RenderedArticle,
} from "../render";
import type { ArticleTemplateDef, DossierRenderInput } from "./types";

export const QUOTE_BLOG_LEAD = "坂井新奈ブログでの名言を紹介する。";

/** 記事 (ブログ以外) からの名言のリード */
export function quoteArticleLead(label: string): string {
  return `『${label}』での坂井新奈の名言を紹介する。`;
}

/** `坂井新奈ブログ「包まれて」` → `ブログ「包まれて」`。パターン外はそのまま */
export function quoteBlogTitle(assetTitle: string): string {
  const m = assetTitle.match(/^.+?ブログ(「.*」)\s*$/);
  return m ? `ブログ${m[1]}` : assetTitle || "無題";
}

/** 記事 (ブログ以外) からの名言のタイトル。`B.L.T. SUMMER CANDY 2026` → `『B.L.T. SUMMER CANDY 2026』より` */
export function quoteArticleTitle(label: string): string {
  return `『${label || "無題"}』より`;
}

/** このテンプレートが作る記事のタイトルか (紐づく記事からテンプレートを推すのに使う) */
export function isQuoteBlogTitle(articleTitle: string): boolean {
  return articleTitle.startsWith("ブログ「") || /^『.+』より$/.test(articleTitle);
}

/** 公式ブログ (本人・他メンバー) か坂道アーカイブのブログの URL */
const BLOG_URL_RE = /\/diary\/detail\/|archive\.sakamichi\.co\/[^/]+\/blogs\//;

/**
 * メンバーのブログか。取り込みはブログ本文に `〜ブログ「…」` の題を付けるので、まずそれで見る。
 * 画像だけのグループは題が出典のままなので URL でも見る
 */
function isBlogGroup(b: BlogGroup): boolean {
  return isBlogAssetTitle(b.title) || BLOG_URL_RE.test(b.url ?? "");
}

/** 出典の題は取り込みによって末尾に改行が付いている (`B.L.T. 2025年6月号\n`) */
function cleanLabel(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}

/**
 * ブログ以外の出典 (記事) の抜粋を、出典 (URL) ごとにまとめる。
 * `classifyMaterials` は画像の抜粋 (雑誌のページの OCR) を捨てるので、抜粋はアセットから直接拾う。
 * ひなたぼっこ日記・トークは本人の言葉ではない / 別の型なので数えない
 */
function quotedArticles(blogs: BlogGroup[], assets: ArticleAssetInput[]): BlogGroup[] {
  const out = new Map<BlogGroup, BlogGroup>();
  for (const a of assets) {
    if (isTalk(a) || a.excerpts.length === 0) continue;
    // classifyMaterials と同じまとめ方 (URL ごと。URL の無いものはアセット 1 件で 1 グループ)
    const url = a.source?.url ?? null;
    const group = url
      ? blogs.find((b) => b.url === url)
      : blogs.find((b) => b.url === null && (b.ref === a.id || b.images.some((i) => i.id === a.id)));
    if (!group || group.staff || isBlogGroup(group)) continue;
    const q = out.get(group) ?? { ...group, title: cleanLabel(group.title), excerpts: [], mediaExcerpts: [], images: [] };
    // 出典の宛先は抜粋を取ったアセット (本文 text があればそれ、無ければ最初に抜粋したページ)
    if (a.kind === "text" || !out.has(group)) q.ref = a.id;
    for (const ex of a.excerpts) if (ex && !q.excerpts.includes(ex)) q.excerpts.push(ex);
    out.set(group, q);
  }
  return [...out.values()];
}

export function renderQuoteBlogArticle(input: DossierRenderInput): RenderedArticle {
  const { blogs } = classifyMaterials(input.assets);
  // ひなたぼっこ日記の抜粋は本人の言葉ではない (quotedBlogs が落とす)
  const quotedOwnBlogs = quotedBlogs(blogs).filter(isBlogGroup);
  const articles = quotedArticles(blogs, input.assets);
  const quoted = [...quotedOwnBlogs, ...articles];
  if (quoted.length === 0) {
    throw new TemplateInputError(
      "ブログか記事の抜粋が企画にありません。ブログ本文や記事 (雑誌のページの OCR など) を範囲選択して抜粋を入れてください"
    );
  }
  if (quoted.length > 1) {
    throw new TemplateInputError(
      `抜粋のあるブログ・記事が ${quoted.length} 本あります。言葉記事は 1 本のブログ・記事につき 1 記事なので、企画を分けてください`
    );
  }
  const source = quoted[0];
  const isBlog = quotedOwnBlogs.length === 1;
  // 出典はこの 1 件 (トークやブログ画像が一緒に入っていても載せない)
  const { sources, talkSourceNo } = numberSources([source], []);

  const body: string[] = [isBlog ? QUOTE_BLOG_LEAD : quoteArticleLead(source.title), ""];
  for (const ex of source.excerpts) body.push(blockquote(ex), "");

  return {
    title: isBlog ? quoteBlogTitle(source.title) : quoteArticleTitle(source.title),
    tags: [],
    body: joinBody(body),
    sources,
    parts: buildParts({ quoted, reports: [], tiktoks: [], talks: [], blogs: [], talkSourceNo }),
    dates: { date: null, dateDisplay: null, dateMode: null },
    draft: false,
    frontmatterExtra: { dossier: dossierSnapshot(input.dossier, input.today) },
  };
}

const SHAPE = `## 言葉（ブログ・記事の名言）の記事の形

1. 冒頭の 1 文: 「${QUOTE_BLOG_LEAD}」。ブログ以外なら「${quoteArticleLead("B.L.T. SUMMER CANDY 2026")}」
2. 引用ブロック (\`> \`)。抜粋 1 つにつき 1 つ

これだけの記事。見出し・箇条書き・背景の説明・感想・関連メディアは無い。

- 冒頭の文と引用は、機械が抜粋から作る。頼まれないのに書き直さない
- 引用を足すときは、この記事と同じブログ・記事 (1 本だけ) の文を、改行・絵文字も含めて 1 字も変えずに引用ブロックに入れ、引用の終わりに出典を付ける
- \`{q}\` \`{/q}\` は人が選んだ一節の印。消さない・付けない`;

export const QUOTE_BLOG_TEMPLATE: ArticleTemplateDef = {
  key: "quote_blog",
  articleType: "quote",
  needsAi: false,
  shape: SHAPE,
  // 引用そのものが本文。見出しも出典行も付けず、地の文の末尾に足す
  appendLayout: NO_QUOTES_APPEND_LAYOUT,
  render: renderQuoteBlogArticle,
};
