/**
 * 記事テンプレートの登録簿 (#169 / #170)。
 *
 * `ArticleTemplate` (Prisma enum) の値ごとに定義を引く。この登録簿が実装状況の正
 * (全 8 つ実装済み。器のもの = meetgreet / live は `render: null` で器側が組む)。
 */

import type { ArticleTemplate } from "@prisma/client";
import { MEETGREET_APPEND_LAYOUT } from "@/lib/meetgreet/append";
import { ATTRIBUTE_TEMPLATE } from "./attribute";
import { COLUMN_TEMPLATE } from "./column";
import { ITEM_TEMPLATE } from "./item";
import { LIVE_TEMPLATE } from "./live";
import { OUTING_TEMPLATE } from "./outing";
import { QUOTE_BLOG_TEMPLATE } from "./quote-blog";
import { QUOTE_SITUATIONAL_TEMPLATE } from "./quote-situational";
import { MEETGREET_REPORTS_LAYOUT } from "@/lib/meetgreet/article";
import { QUOTES_HEADING } from "../render";
import { MACHINE_SHAPE_RULES } from "./shared";
import type { ArticleTemplateDef } from "./types";

export type {
  AiContext,
  AiDraft,
  AiPrompt,
  AiUsage,
  ArticleAiStatus,
  ArticleTemplateDef,
  DossierPlace,
  DossierRenderInput,
} from "./types";
export { AiDraftSchema, clampAiDraft } from "./types";
export { LIVE_TEMPLATE } from "./live";

const MEETGREET_SHAPE = `## ミーグリの記事の形 (上から順)

1. サムネイル (機械)
2. 冒頭の文: 「2026年11月8日、オンラインミート＆グリートが開催された。坂井新奈が参加し、後日のブログやトークでその様子を振り返っている。」の 2 文 (会場に行く回は「リアルミート＆グリート」)
3. \`${QUOTES_HEADING}\`: 本人のブログの引用ブロックと、その下の \`*引用: …*\` の行 (機械)
4. \`${MEETGREET_REPORTS_LAYOUT.heading}\`: X の投稿の埋め込み (機械)
5. \`## 関連メディア\` (機械)

${MACHINE_SHAPE_RULES}
- その日のことを書き足すなら、冒頭の段落の後、\`${QUOTES_HEADING}\` の前に短い地の文で置く。新しい \`##\` は、頼まれたときだけ立てる`;

/** ミーグリ。組み立ては器側 (`buildMeetGreetArticle`) が開催日などと合わせて行う */
export const MEETGREET_TEMPLATE: ArticleTemplateDef = {
  key: "meetgreet",
  articleType: "event",
  needsAi: false,
  shape: MEETGREET_SHAPE,
  appendLayout: MEETGREET_APPEND_LAYOUT,
  render: null,
};

/** **この順で画面の選択肢と `selectableTemplates` に出る** (言葉の 2 つを隣に) */
const TEMPLATES: Partial<Record<ArticleTemplate, ArticleTemplateDef>> = {
  meetgreet: MEETGREET_TEMPLATE,
  live: LIVE_TEMPLATE,
  quote_blog: QUOTE_BLOG_TEMPLATE,
  quote_situational: QUOTE_SITUATIONAL_TEMPLATE,
  attribute: ATTRIBUTE_TEMPLATE,
  outing: OUTING_TEMPLATE,
  item: ITEM_TEMPLATE,
  column: COLUMN_TEMPLATE,
};

export function getTemplate(key: ArticleTemplate): ArticleTemplateDef | null {
  return TEMPLATES[key] ?? null;
}

/** 器を持たないドシエが選べるテンプレート (実装済みのものだけ) */
export function selectableTemplates(): ArticleTemplateDef[] {
  return Object.values(TEMPLATES).filter((t) => t.render !== null);
}
