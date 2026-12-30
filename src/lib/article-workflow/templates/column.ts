/**
 * コラムのテンプレート。
 *
 * ほかの種類と違い、決まった形が無い。人が白紙から書く (`/studio/new`) ので、
 * **書いた本文をそのまま使う** (脚注の番号や行末の空白を落とさない)。機械が足す章も無い。
 * 頼まれたときだけ AI が下書きを書く。
 */

import { buildMaterialsText } from "../materials";
import { classifyMaterials, dossierSnapshot, numberSources, type RenderedArticle } from "../render";
import { AI_BODY_APPEND_LAYOUT, aiSystemPrompt, EDITORIAL_RULES, normalizeAiTags } from "./shared";
import type { AiContext, AiDraft, AiPrompt, ArticleTemplateDef, DossierRenderInput } from "./types";

const RULES = `あなたは日向坂46・坂井新奈のアーカイブサイト「世界新奈」の編集者です。
素材を読んで、「コラム」記事の下書きを書きます。コラムとは、坂井新奈についての 1 つの話題を、
書き手が読み物としてまとめる記事です。仕上げは人がします。

## 本文の形

- 決まった章立ては無い。書き出しで何についての話かを示し、話の順に段落で書く
- 長くなるときだけ \`## \` の見出しで区切る
- **素材にもとづく文の末尾に、出典を \`^[n]\` で付ける。** n は素材に書いてある番号をそのまま使う。番号の無い出典を作らない
- ブログなど公開の文を引くときは \`> \` の引用ブロックにする
- 既存記事へのリンクは \`[[記事タイトル]]\`。**リンクしてよいのは「既存記事のタイトル」に挙げたものだけ**
- 書き手の感想や意見を作らない。感想が要る所は書かずに空ける
- 「関連メディア」の章・frontmatter・記事のタイトルは書かない

${EDITORIAL_RULES}

## 出力

JSON で返す。
- body: 本文 (Markdown)。上の形に従う
- tags: 記事のタグ。「既存のタグ」から 0〜4 個選ぶ。記事の主題を表すものだけ
- title / date / dateDisplay: この記事の型では使わない。null を返す

## 注意

- 素材が少ないときは、短いまま終える
`;

export function columnPrompt(input: DossierRenderInput, context: AiContext): AiPrompt {
  const materials = buildMaterialsText(input);
  return {
    system: aiSystemPrompt(RULES, context),
    user: [`記事のタイトル: ${input.dossier.title}`, "", "以下の素材から、コラムの下書きを書いてください。", "", materials.text].join("\n"),
    included: materials.included,
    truncated: materials.truncated,
  };
}

export function renderColumnArticle(input: DossierRenderInput, draft?: AiDraft | null): RenderedArticle {
  const { blogs, talks } = classifyMaterials(input.assets);
  const { sources } = numberSources(blogs, talks);
  return {
    title: input.dossier.title,
    tags: draft ? normalizeAiTags(draft.tags) : [],
    body: `${(draft?.body ?? "").replace(/\r\n?/g, "\n").trim()}\n`,
    sources,
    parts: { quotes: [], reports: [], tiktoks: [], talks: [], blogImages: [] },
    dates: { date: null, dateDisplay: null, dateMode: null },
    draft: true,
    frontmatterExtra: { dossier: dossierSnapshot(input.dossier, input.today) },
  };
}

export const COLUMN_TEMPLATE: ArticleTemplateDef = {
  key: "column",
  articleType: "column",
  needsAi: true,
  appendLayout: AI_BODY_APPEND_LAYOUT,
  render: renderColumnArticle,
  prompt: columnPrompt,
  defaultRules: RULES,
};
