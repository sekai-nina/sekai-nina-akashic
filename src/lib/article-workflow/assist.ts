/**
 * 作業台の「AI に頼む」(人が雑に書いたメモを、素材と脚注を使って記事の文に整える)。DB に触らない純粋関数。
 *
 * 流れ (`docs/article-studio-design.md` の「AI に頼む」):
 * 1. 人が本文に書きたいことを雑に書き (メモ・箇条書き)、整えたい部分を選ぶ (選ばなければ本文全体)
 * 2. 指示 (任意) を添えて頼む → AI は選んだ部分だけを書き直して返す。事実には素材の番号で ^[n] を付ける
 * 3. 案を見て「入れる」か、指示を足して直させる (前の案と指示を渡して、もう一度)
 *
 * 本文が空なら「書く」: 指示 (どんな記事にしたいか・何を中心に) だけで、素材から本文の下書きを書かせる。
 * 記事の形はテンプレートのルール文 (`templateRules`) を参考に渡す
 *
 * 番号は 3 種類ある。取り違えると脚注が宛先を失うので、ここで変換する:
 * - 素材の番号 `^[n]`: `buildMaterialsText` の見出しの番号 (`numberSources`)。AI はこれを使う
 * - 本文に既にある番号 (記事 / 下書きの番号): 同じアセットの素材があれば素材の番号に直して渡す。
 *   無ければ `^[E<k>]` にして「そのまま残す」と指示し、返ってきたら `^[k]` に戻す
 * - 返ってきた素材の番号は、呼び出し側 (画面) がアセットから記事の番号に直す (出典が無ければ作る)
 */

import { EDITORIAL_RULES, TALK_RULE } from "./templates/shared";

/** AI に渡す本文 (前後の文脈) の上限文字数 */
export const MAX_CONTEXT_CHARS = 8_000;
/** 整える部分の上限文字数 */
export const MAX_TARGET_CHARS = 6_000;
/** やり取り (前の案と指示) を何往復まで渡すか */
export const MAX_ROUNDS = 4;

export const ASSIST_RULES = `あなたは坂井新奈のアーカイブサイトの記事の編集者です。
人が雑に書いたメモ (書きたいこと・箇条書き・走り書き) を、素材を読んで確かめながら、記事の文に整えます。

## 書き方
- **メモの趣旨と順番を守る。** 書く内容を決めるのは人。メモに無い話題を素材から足さない (指示で頼まれたときを除く)
- メモの事実は素材で確かめ、確かめられた文の末尾に、素材の見出しの番号で \`^[n]\` を付ける (複数なら \`^[1]^[3]\`)
- 素材と食い違うメモは素材に合わせて直す。素材で確かめられないメモの内容は消さずに残し、文末に「（要確認）」を付ける
- メモが箇条書きなら箇条書き (\`- \`)、文章なら文章のまま整える。指示があれば指示に従う
- 記事の文体: 常体 (である調)。坂井新奈は「坂井新奈」と書く。日付・回数・固有名詞は素材のとおり
- \`^[E数字]\` の形の脚注は、本文に既にある出典。消さず、指している事実の文に付けたまま返す
- \`^[3@27:39]\` のように \`@\` と時刻が付いた脚注は、動画のその時刻を指す。時刻も含めてそのまま書き写す (時刻を変えたり外したりしない)
- \`[[…]]\` のリンク・画像・HTML はメモにあるものだけ残す。新しく作らない

## 本文がまだ空のとき (「書く」)
- メモの代わりに**指示**が書きたいことです。指示に沿って、素材から記事の本文を書く (指示が中心にしたいことを中心に。指示に無い話題は、素材にあっても書きすぎない)
- 記事の形 (リード・箇条書き・見出し) は「参考: このテンプレートの書き方」に合わせる。無ければリード 1 文 + 事実の箇条書き
- 事実の文には必ず素材の番号で \`^[n]\` を付ける

## 返すもの
- body に、整えた部分**だけ** (本文が空なら書いた本文) を Markdown で入れる (前後の本文・前置き・説明は書かない)
- tags は空配列、title・date・dateDisplay は null`;

export interface AssistRound {
  /** その回に人が書いた指示 (空でもよい) */
  instruction: string;
  /** AI の案 (素材の番号のまま) */
  result: string;
}

export interface AssistPromptInput {
  /** テンプレートの名前 (「スナップ」など。無ければ null) */
  templateLabel: string | null;
  articleTitle: string;
  materialsText: string;
  /** 本文全体 (文脈。番号は素材の番号に直したもの) */
  body: string;
  /** 整える部分 (番号は素材の番号に直したもの)。本文全体を頼むときは body と同じ */
  target: string;
  /** 本文全体を頼んでいる */
  whole: boolean;
  instruction: string;
  rounds: AssistRound[];
  /** テンプレートのルール文 (本文が空で「書く」ときだけ、記事の形の参考に渡す) */
  templateRules?: string | null;
}

/** 本文が空で、指示から書く */
export function isWriteMode(input: { target: string }): boolean {
  return !input.target.trim();
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…（以下略）`;
}

export function buildAssistPrompt(input: AssistPromptInput): { system: string[]; user: string } {
  const parts: string[] = [
    input.materialsText.trimEnd(),
    "",
    `# 記事「${input.articleTitle}」${input.templateLabel ? ` (${input.templateLabel})` : ""}`,
    "",
  ];
  const write = isWriteMode(input);
  if (!input.whole && !write) {
    parts.push("## 本文全体 (文脈。ここは書き直さない)", "", clip(input.body, MAX_CONTEXT_CHARS).trimEnd() || "(空)", "");
  }
  if (write) parts.push("## 本文", "", "(まだ空。指示に沿って、素材から本文を書く)", "");
  else
    parts.push(
      input.whole ? "## 整える本文 (人のメモ。本文全体)" : "## 整える部分 (人のメモ)",
      "",
      clip(input.target, MAX_TARGET_CHARS).trimEnd(),
      ""
    );
  const rounds = input.rounds.slice(-MAX_ROUNDS);
  rounds.forEach((r, i) => {
    parts.push(
      `## ${i + 1} 回目の指示`,
      "",
      r.instruction.trim() || "(指示なし)",
      "",
      `## ${i + 1} 回目にあなたが返した案`,
      "",
      r.result.trimEnd(),
      ""
    );
  });
  parts.push(
    rounds.length ? "## 今回の指示 (前の案を、この指示で直す)" : "## 指示",
    "",
    input.instruction.trim() || "(指示なし。メモを記事の文に整える)",
    ""
  );
  const system = [ASSIST_RULES, `${EDITORIAL_RULES}\n\n${TALK_RULE}`];
  if (write && input.templateRules?.trim()) {
    system.push(
      `## 参考: このテンプレートの書き方 (記事の形・文体だけ参考にする。tags・title・date の指示は無視してよい)\n\n${input.templateRules}`
    );
  }
  return { system, user: parts.join("\n") };
}

/**
 * 本文の番号を AI に渡す形にする。`toMaterial` (本文の番号 → 素材の番号) にあるものは素材の番号へ、
 * 無いものは `^[E<k>]` にする
 */
export function toAssistCitations(text: string, toMaterial: ReadonlyMap<number, number>): string {
  // 時刻 (`^[3@27:39]`) は残す (AI が書き直しても同じ場面を指す)
  return text.replace(/\^\[(\d+)(@[\d:]+)?\]/g, (_, k: string, at: string | undefined) => {
    const m = toMaterial.get(Number(k));
    return m !== undefined ? `^[${m}${at ?? ""}]` : `^[E${k}${at ?? ""}]`;
  });
}

/**
 * AI の案を後始末する。素材に無い番号の `^[n]` は落とす (AI が作った番号)。`^[E<k>]` は `keptNos` にあれば
 * `^[k]` に戻す (本文に元からあった番号)、無ければ落とす。使った素材の番号を返す (画面が記事の番号に直す)
 */
export function finishAssistText(
  text: string,
  materialNos: ReadonlySet<number>,
  keptNos: ReadonlySet<number>
): { text: string; used: number[] } {
  const used = new Set<number>();
  const out = text
    .replace(/\r\n?/g, "\n")
    .replace(/\^\[(E?)(\d+)(@\d{1,2}(?::\d{2}){1,2})?\]/g, (_, e: string, n: string, at: string | undefined) => {
      const no = Number(n);
      if (e) return keptNos.has(no) ? `^[E${no}${at ?? ""}]` : "";
      if (!materialNos.has(no)) return "";
      used.add(no);
      return `^[${no}${at ?? ""}]`;
    })
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
  return { text: out, used: [...used].sort((a, b) => a - b) };
}

/**
 * 画面側: 素材の番号を記事 (下書き) の番号に、`^[E<k>]` を `^[k]` に直す。
 * `toArticle` に無い素材の番号 (出典にできなかったもの) は落とす。
 * 値が文字列 (`"5@27:39"`) なら時刻つきの脚注にする (見返しメモ。動画 1 本の出典の、その時刻)
 */
export function applyArticleNumbers(text: string, toArticle: ReadonlyMap<number, number | string>): string {
  return text.replace(/\^\[(E?)(\d+)(@\d{1,2}(?::\d{2}){1,2})?\]/g, (_, e: string, n: string, at: string | undefined) => {
    if (e) return `^[${n}${at ?? ""}]`;
    const k = toArticle.get(Number(n));
    if (k === undefined) return "";
    if (typeof k === "string") return `^[${k}]`;
    return `^[${k}${at ?? ""}]`;
  });
}
