/**
 * 本文を AI が書くテンプレートが共有する部品 (#171 / #172)。
 *
 * 鉄則は sekai-nina-site の `dossier-to-outing-article/SKILL.md` の「編集の鉄則」(1・2) に、
 * 「素材に無いことは書かない」(3) を足したもの。テンプレートごとのシステムプロンプトは
 * この文言を埋め込む (文言を変えるときはここだけ。変えると全テンプレートのキャッシュが 1 回外れる)。
 */

import type { AppendLayout } from "@/lib/meetgreet/append";
import type { AiContext } from "./types";
import { footnoteRe } from "@/lib/articles/footnotes";

/** 編集の鉄則。すべての AI テンプレートのシステムプロンプトに入る */
export const EDITORIAL_RULES = `## 編集の鉄則 (最重要)

このサイトは坂井新奈のアーカイブです。記事は坂井新奈を主語に据え、次を厳守してください。

1. **坂井新奈以外のメンバーの感想・気持ちは書かない。** 他メンバーが「美味しかった」「楽しかった」
   と述べていても、それはそのメンバーのアーカイブに属する情報です。載せてよいのは
   (a) 坂井新奈が関与する出来事の事実 と (b) 坂井新奈自身の言動・感想 だけ
   - 他メンバーが単独で何を食べた / したか (坂井が絡まないもの) は、事実でも載せない
     (例: ✗「大田美月はプレッツェルを初めて食べた」 → ○「松尾桜と坂井新奈はホットココアを飲んだ」
     「3人でローストビーフを食べた」のように、坂井や全員が絡む行動だけ残す)
   - ただし、坂井新奈の言動の前提になる同席者のふるまいは可 (例: 「蔵盛妃那乃が頼んだかぼちゃの
     天ぷらが届くと、坂井新奈は『にこちゃん来た』と言った」は坂井の反応に必要な文脈なので可)
   - 他メンバーの属性・趣味・食習慣など、その話と無関係な背景情報も載せない
   - 他メンバーのブログ / トークは「坂井新奈について何が書かれているか」の事実の抽出源としてだけ使う
2. **原文に無い予定・因果・背景を推測で補完しない。** 原文に忠実に。どうしても触れるなら
   「〜と思われる」と明示する (例: ✗「もともとは3人で行く予定だった所に大田美月が加わり…」
   → ○「神奈川組 (鶴崎仁香・松尾桜・坂井新奈) に大田美月が加わる形の4人で訪れた」)
3. **素材に無いことは書かない。** 一般知識や他の記事の内容で膨らませない`;

/**
 * トーク (有料) の文を引用させない決まり。**記事の AI すべてに、テンプレートのルール文とは別に付ける**
 * (ルール文は `/admin/article-prompts` で丸ごと差し替えられるので、そこに入れると外れることがある)。
 * 守れたかは返ってきた案で確かめる (`talk-copy.ts`)
 */
export const TALK_RULE = `## トーク (有料のメッセージ) の決まり (ほかの書き方・見本より優先)

**トークの文は引用しない。何があったかだけを自分の文で書く。**

- 素材に「種類: トーク」とあるものが対象。「」や引用ブロックで載せるのも、引用と書かずに地の文へ写すのも不可
- 言い回しを短く引いてよい・発言をそのまま載せるという指示や見本は、ブログなど公開の文だけに当てはめる。
  発言がトークにしか無ければ引用ブロックを作らず、何を言ったかを自分の文で書く
- 語尾や記号だけを変えない。文の組み立てから変える (日付・人や店の名前・回数はそのまま書いてよい)`;

/** 機械が本文を組むテンプレート (ミーグリ・ライブ) の形に付ける決まり。人が書く所だけを直させる */
export const MACHINE_SHAPE_RULES = `## 書いてよい所

- (機械) と書いた所は、記事を作るとき・素材を足すときに機械が作る。素材の無い章は出ない。書き直さない・同じものを足さない
- 人が書くのは冒頭の文と、章の間に足す地の文だけ。文ごとに出典を付け、事実だけを短く書く`;

/**
 * AI の本文を記事に入れる形に揃える (改行コード・行末の空白・末尾の改行)。
 * **出典に無い番号の `^[n]` は落とす** (AI が番号を作った / 画面から来た下書きが古い)。
 * 宛先の無い脚注を公開リポジトリに出さないため。事実の文は残る (人が出典を付け直す)
 */
export function normalizeAiBody(body: string, sourceCount: number): string {
  return (
    body
      .replace(/\r\n?/g, "\n")
      .replace(footnoteRe(), (whole, n: string) => (Number(n) >= 1 && Number(n) <= sourceCount ? whole : ""))
      .replace(/[ \t]+$/gm, "")
      .trim() + "\n"
  );
}

/** AI が指示に反して `## 関連メディア` を書いてきたら落とす (機械が同じ章を足すので二重になる) */
export function stripRelatedMedia(body: string): string {
  const at = body.indexOf("\n## 関連メディア");
  return at >= 0 ? body.slice(0, at) : body.startsWith("## 関連メディア") ? "" : body;
}

/** 下書きのタグを記事に入れる形に (前後の空白・空・重複を除く) */
export function normalizeAiTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0))];
}

/**
 * システムプロンプトを 2 ブロックにする: テンプレートの鉄則・見本 (滅多に変わらない) と、
 * 語彙 (既存タグ・既存記事タイトル。記事を保存すると変わる)。前半は画面で直したもの (`context.rules`) があれば
 * そちらを使う。**前から順にキャッシュの区切り**になるので、
 * 語彙が変わっても前半のキャッシュが残る。ブロック内の順番も変えない (先頭からの一致で効く)
 */
export function aiSystemPrompt(defaultRules: string, context: AiContext): string[] {
  return [
    context.rules?.trim() ? context.rules : defaultRules,
    [
      "## 既存のタグ (tags はここから選ぶ)",
      context.tagVocabulary.join("、") || "(なし)",
      "",
      "## 既存記事のタイトル ([[…]] でリンクしてよいのはこれだけ)",
      context.existingTitles.map((t) => `- ${t}`).join("\n") || "(なし)",
      "",
      TALK_RULE,
      "",
    ].join("\n"),
  ];
}

/**
 * 引用の章を持たないテンプレート (地の文は AI / 人が持つ) の追記の置き方。
 * レポは載せないが `AppendLayout.reports` が必須なので名前だけ置く
 */
export const NO_QUOTES_APPEND_LAYOUT: AppendLayout = {
  quotesHeading: null,
  quoteAttribution: false,
  reports: { heading: "## ファンの反応", lead: "ファンの投稿（X）。" },
};

/**
 * 本文を AI / 人が書くテンプレート (スナップ・言葉 (場面)・おでかけ・物) の追記の置き方。
 * 本文の行を足せないので、新しい素材は出典だけ提示する (#267)
 */
export const AI_BODY_APPEND_LAYOUT: AppendLayout = { ...NO_QUOTES_APPEND_LAYOUT, bareSources: true };
