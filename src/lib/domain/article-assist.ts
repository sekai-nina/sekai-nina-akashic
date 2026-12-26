/**
 * 作業台の「AI に頼む」(人のメモを素材と脚注で整える) のサーバー側。DB の記事には書かない (費用はかかる)。
 * 組み立て・番号の変換は `src/lib/article-workflow/assist.ts` (純粋関数)。
 *
 * - 全テンプレートで使う。テンプレートが本文を機械で組む型 (言葉・ミーグリなど) でも、素材を外部の AI に出すので
 *   企画の機密は `MAX_EXTERNAL_AI_CLEARANCE` 以下に限る (アセットは `loadRenderInput` が記事に載せられるものに絞る)
 * - モデルは組み込みと同じ (`ARTICLE_MERGE_AI_MODEL`)。部分の書き直しで、人が見比べてから入れる
 */

import { ARTICLE_TEMPLATE_LABELS } from "@/lib/utils";
import { MAX_EXTERNAL_AI_CLEARANCE } from "@/lib/meetgreet/config";
import { classifyMaterials, numberSources } from "@/lib/article-workflow/render";
import { buildMaterialsText } from "@/lib/article-workflow/materials";
import { getTemplate } from "@/lib/article-workflow/templates";
import { TemplateInputError } from "@/lib/article-workflow/errors";
import {
  ARTICLE_AI_FEATURE,
  ARTICLE_MERGE_AI_MODEL,
  ArticleAiError,
  isArticleAiConfigured,
} from "@/lib/article-workflow/llm";
import {
  MAX_ROUNDS,
  MAX_TARGET_CHARS,
  buildAssistPrompt,
  finishAssistText,
  toAssistCitations,
  type AssistRound,
} from "@/lib/article-workflow/assist";
import { generateWithoutTalkCopies } from "@/lib/article-workflow/talk-guard";
import { TALK_COPY_MESSAGE, type TalkCopy } from "@/lib/article-workflow/talk-copy";
import { recordUsage } from "@/lib/costs/usage";
import { EXTERNAL_AI_OK } from "./dossier-materials";
import { loadRenderInput } from "./dossier-article";
import { getDossierArticleWorkflow } from "./dossier-article-workflow";
import type { ActingUser } from "./article-workflow";
import { logAudit } from "./audit";
import { getArticlePromptRules } from "./article-prompt-setting";
import { findTalkCopies, talkTextsOf } from "./talk-copy";
import { watchNotesForAssist } from "./watch-notes";
import { footnoteRe } from "@/lib/articles/footnotes";

export interface AssistRequest {
  /** 整える部分 (本文の番号のまま) */
  target: string;
  /** 本文全体 (文脈) */
  body: string;
  /** 本文全体を頼んでいる */
  whole: boolean;
  articleTitle: string;
  instruction: string;
  /** これまでの案と指示 (素材の番号のまま。前の返り値をそのまま渡す) */
  rounds: AssistRound[];
  /** 本文 (target・body) にある番号と、それが指すアセット (記事の出典 / 下書きの出典) */
  citations: { no: number; assetId: string | null }[];
  /** 一緒に渡す見返しメモ (企画の DossierWatchNote の ID。メモと前後の字幕を素材に足す) */
  watchNoteIds?: string[];
}

export type AssistResult =
  | {
      ok: true;
      /** 案 (素材の番号 `^[n]` と、本文に元からあった番号 `^[E<k>]`) */
      text: string;
      /** 案で使った素材の番号と、そのアセット (画面が記事の番号に直す) */
      /**
       * 見返しメモは `at` (秒) を持つ。出典は動画 1 本につき 1 つ (`url` は時刻なし) で、
       * 画面が本文の `^[n]` を `^[記事の番号@時刻]` にする
       */
      sources: { no: number; assetId: string | null; label: string; at?: number; url?: string | null }[];
      /** 言い直しても残った、トークの文とほぼ同じ所。あれば画面はこの案を本文に入れさせない */
      talkCopies: TalkCopy[];
      model: string;
      costUsd: number | null;
    }
  | { ok: false; error: string };

const fail = (error: string): AssistResult => ({ ok: false, error });

export async function assistArticleText(user: ActingUser, dossierId: string, req: AssistRequest): Promise<AssistResult> {
  const target = String(req.target ?? "");
  const instructionText = String(req.instruction ?? "").trim();
  // 本文が空なら指示から書く (指示が無いと何を書くか決まらない)
  const watchNoteIds = Array.isArray(req.watchNoteIds) ? req.watchNoteIds.filter((x): x is string => typeof x === "string") : [];
  if (!target.trim() && !instructionText && !watchNoteIds.length) return fail("どんな記事にしたいか (何を中心に書くか) を指示に書いてください");
  if (target.length > MAX_TARGET_CHARS) return fail(`一度に頼めるのは ${MAX_TARGET_CHARS} 字までです。部分を選んで頼んでください`);
  if (!isArticleAiConfigured()) return fail("AI が使えません (ANTHROPIC_API_KEY が未設定です)");

  const workflow = await getDossierArticleWorkflow(user, dossierId);
  if (!workflow) return fail("企画が見つかりません");
  if (!workflow.editable) return fail("この企画を編集する権限がありません");
  const { dossier } = workflow;
  if (!EXTERNAL_AI_OK.has(dossier.classification)) {
    return fail(`企画が ${dossier.classification} なので AI に渡せません (${MAX_EXTERNAL_AI_CLEARANCE} 以下のみ)`);
  }
  // 素材の読み方はテンプレートに依らない (本文全文を読む)。未設定なら AI テンプレートの既定で読む
  const template = getTemplate(workflow.template ?? "attribute") ?? getTemplate("attribute")!;
  let input;
  try {
    ({ input } = await loadRenderInput(user, dossier, template, { withTexts: true }));
  } catch (e) {
    if (e instanceof TemplateInputError) return fail(e.message);
    throw e;
  }

  const { blogs, talks } = classifyMaterials(input.assets);
  const { sources } = numberSources(blogs, talks);
  const materials = buildMaterialsText(input);
  // 見返しメモは素材の続きの番号で渡す (時刻ごとに別の出典)
  const watched = await watchNotesForAssist(
    user,
    dossierId,
    watchNoteIds,
    sources.reduce((m, s) => Math.max(m, s.sourceNo), 0) + 1
  );
  const materialsText = watched.text ? `${materials.text.trimEnd()}\n\n${watched.text}` : materials.text;
  const byAsset = new Map<string, number>();
  for (const s of sources) if (s.assetId && !byAsset.has(s.assetId)) byAsset.set(s.assetId, s.sourceNo);
  // 本文の番号 → 素材の番号 (同じアセットの素材があるもの)。無いものは E を付けて残させる
  const toMaterial = new Map<number, number>();
  const kept = new Set<number>();
  for (const c of Array.isArray(req.citations) ? req.citations : []) {
    const no = Number(c?.no);
    if (!Number.isInteger(no) || no < 1) continue;
    const m = typeof c.assetId === "string" ? byAsset.get(c.assetId) : undefined;
    if (m !== undefined) toMaterial.set(no, m);
    else kept.add(no);
  }
  // 本文にあるのに対応の来なかった番号も残させる
  for (const [, n] of `${target}\n${req.body ?? ""}`.matchAll(footnoteRe())) {
    if (!toMaterial.has(Number(n))) kept.add(Number(n));
  }

  const rounds = (Array.isArray(req.rounds) ? req.rounds : [])
    .slice(-MAX_ROUNDS)
    .map((r) => ({ instruction: String(r?.instruction ?? "").slice(0, 1000), result: String(r?.result ?? "").slice(0, MAX_TARGET_CHARS * 2) }));
  const prompt = buildAssistPrompt({
    templateLabel: workflow.template ? ARTICLE_TEMPLATE_LABELS[workflow.template] : null,
    articleTitle: String(req.articleTitle ?? "").slice(0, 200) || dossier.title,
    materialsText,
    body: toAssistCitations(String(req.body ?? ""), toMaterial),
    target: toAssistCitations(target, toMaterial),
    whole: req.whole === true,
    instruction:
      String(req.instruction ?? "").slice(0, 1000) ||
      (watchNoteIds.length ? "見返しメモの場面を、メモの順に記事の文にする" : ""),
    rounds,
    // 本文が空で書くときだけ、記事の形の参考にテンプレートのルール文を渡す (画面で直したものがあればそれ)
    templateRules:
      !target.trim() && workflow.template && template.needsAi
        ? ((await getArticlePromptRules(template.key)) ?? template.defaultRules)
        : null,
  });

  const materialNos = new Set([...sources.map((s) => s.sourceNo), ...watched.sources.map((s) => s.no)]);
  // トークの文の写しを探す相手: 渡した素材と、本文がもう出典にしているもの (企画に無い出典も)
  const talkScope = {
    assetIds: [
      ...input.assets.map((a) => a.id),
      ...(Array.isArray(req.citations) ? req.citations : [])
        .slice(0, 500)
        .flatMap((c) => (typeof c?.assetId === "string" ? [c.assetId] : [])),
    ],
    talks: talkTextsOf(input.assets),
  };
  let generated;
  try {
    generated = await generateWithoutTalkCopies(
      { ...prompt, included: materials.included, truncated: materials.truncated },
      ARTICLE_MERGE_AI_MODEL,
      (draft) => findTalkCopies(user, finishAssistText(draft.body, materialNos, kept).text, talkScope)
    );
  } catch (e) {
    if (e instanceof ArticleAiError) return fail(e.message);
    throw e;
  }

  let costUsd: number | null = null;
  try {
    const recorded = await recordUsage({
      provider: "anthropic",
      model: generated.model,
      feature: ARTICLE_AI_FEATURE,
      inputTokens: generated.usage.inputTokens,
      cachedInputTokens: generated.usage.cachedInputTokens,
      outputTokens: generated.usage.outputTokens,
      requests: generated.requests,
    });
    costUsd = recorded.costUsd;
  } catch (e) {
    console.error("[article-assist] recordUsage failed", e);
  }
  await logAudit({
    actorId: user.id,
    action: "dossier.article.ai_assist",
    targetType: "Dossier",
    targetId: dossierId,
    metadata: {
      template: workflow.template,
      model: generated.model,
      ...generated.usage,
      costUsd,
      targetChars: target.length,
      whole: req.whole === true,
      round: rounds.length + 1,
      requests: generated.requests,
      talkCopies: generated.copies?.length ?? null,
    },
  }).catch((e: unknown) => console.error("[article-assist] logAudit failed", e));

  if (!generated.copies) return fail(`案が「${TALK_COPY_MESSAGE}」に当たらないかを確かめられませんでした。もう一度頼んでください`);
  const done = finishAssistText(generated.draft.body, materialNos, kept);
  if (!done.text.trim()) return fail("AI が何も返しませんでした。指示を変えてやり直してください");
  return {
    ok: true,
    text: done.text,
    sources: done.used.map((no) => {
      const w = watched.sources.find((x) => x.no === no);
      if (w) return { no, assetId: w.assetId, label: w.label, at: w.at, url: w.url };
      const s = sources.find((x) => x.sourceNo === no)!;
      return { no, assetId: s.assetId, label: s.label };
    }),
    talkCopies: generated.copies,
    model: generated.model,
    costUsd,
  };
}
