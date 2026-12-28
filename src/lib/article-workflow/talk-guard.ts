/**
 * AI に書かせ、トークの文の写しがあれば **1 回だけ** 言い直させる。記事の AI (「AI に頼む」・テンプレートの下書き・
 * 組み込み) はすべてここを通す。残った写しは `copies` で返し、呼び出し側がその案を本文に入れさせない。
 */

import { ArticleAiError, generateArticleDraft, type GeneratedDraft } from "./llm";
import type { AiDraft, AiPrompt } from "./templates/types";
import type { TalkCopy } from "./talk-copy";

/** 画面・API の `maxDuration` (300 秒) の中で結果を返すための、2 回分の合計の上限 */
const TOTAL_BUDGET_MS = 270_000;
/** 残りがこれより短ければ言い直させない (途中で切れて費用だけかかる) */
const MIN_REWRITE_MS = 30_000;

export interface CheckedDraft extends GeneratedDraft {
  /** 残った写し。null は確かめられなかった (入れさせない) */
  copies: TalkCopy[] | null;
  /** AI を呼んだ回数 (費用の申告に使う。`usage` は合計) */
  requests: number;
}

/** 案のうち、トークの写しが無いかを見る文 (題・本文・ひとこと) */
export const draftText = (d: AiDraft) => [d.title, d.body].filter(Boolean).join("\n") + (d.hitokoto ? `\n\n${d.hitokoto}` : "");

/** 言い直しの依頼。前の案と、写しになっている所を添える */
export function talkRewritePrompt(prompt: AiPrompt, draft: AiDraft, copies: readonly TalkCopy[]): AiPrompt {
  return {
    ...prompt,
    user: [
      prompt.user.trimEnd(),
      "",
      "## あなたが前に返した案",
      "",
      ...(draft.title ? [`title: ${draft.title}`, ""] : []),
      draft.body.trimEnd(),
      ...(draft.hitokoto ? ["", `hitokoto: ${draft.hitokoto}`] : []),
      "",
      "## 言い直し",
      "",
      "前の案の次の所が、トーク (有料のメッセージ) の文とほぼ同じです。トークの文は引用できません。",
      "何があったかだけを自分の文で書き直してください。語尾や記号だけを変えるのではなく、文の組み立てから変えます。",
      "ほかの所と `^[n]` は変えず、同じ形で案の全体を返してください。",
      "",
      ...copies.map((c) => `- ${c.text.replace(/\s+/g, " ")}`),
      "",
    ].join("\n"),
  };
}

export async function generateWithoutTalkCopies(
  prompt: AiPrompt,
  model: string | undefined,
  /** 案の中の写しを返す (`findTalkCopies`) */
  check: (draft: AiDraft) => Promise<TalkCopy[]>,
  generate: typeof generateArticleDraft = generateArticleDraft
): Promise<CheckedDraft> {
  // 検査の失敗で払った案の費用の申告を落とさない。null (確かめられなかった) で返して入れさせない
  const safeCheck = (draft: AiDraft) =>
    check(draft).catch((e: unknown) => {
      console.error("[talk-guard] トークの写しを確かめられませんでした", e);
      return null;
    });
  const startedAt = Date.now();
  const first = await generate(prompt, model);
  const copies = await safeCheck(first.draft);
  const result: CheckedDraft = { ...first, copies, requests: 1 };
  const left = TOTAL_BUDGET_MS - (Date.now() - startedAt);
  if (!copies?.length || left < MIN_REWRITE_MS) return result;

  let second: GeneratedDraft;
  try {
    second = await generate(talkRewritePrompt(prompt, first.draft, copies), model, { timeoutMs: left, maxRetries: 0 });
  } catch (e) {
    // 言い直しに失敗したら前の案を写しの印つきで返す (どこが問題かは見せる)
    if (e instanceof ArticleAiError) return result;
    throw e;
  }
  return {
    ...second,
    usage: {
      inputTokens: first.usage.inputTokens + second.usage.inputTokens,
      cachedInputTokens: first.usage.cachedInputTokens + second.usage.cachedInputTokens,
      outputTokens: first.usage.outputTokens + second.usage.outputTokens,
    },
    copies: await safeCheck(second.draft),
    requests: 2,
  };
}
