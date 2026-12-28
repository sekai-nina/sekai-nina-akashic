import * as z from "zod";
import { prisma, prismaInternal, withSession } from "@/lib/db";
import { recordUsage } from "@/lib/costs/usage";
import { logAudit } from "@/lib/domain/audit";
import { FOOTNOTE_SOURCE } from "@/lib/articles/footnotes";
import { hasHitokotoField, HITOKOTO_NONE, hitokotoFromAi } from "@/lib/articles/hitokoto";
import { HITOKOTO_RULE } from "@/lib/article-workflow/hitokoto-rule";
import { ARTICLE_AI_FEATURE, ARTICLE_MERGE_AI_MODEL, ArticleAiError, askStructured, isArticleAiConfigured } from "@/lib/article-workflow/llm";
import { generateWithoutTalkCopies } from "@/lib/article-workflow/talk-guard";
import type { TalkCopy } from "@/lib/article-workflow/talk-copy";
import type { AiPrompt, AiUsage } from "@/lib/article-workflow/templates/types";
import { getDossierArticleWorkflow } from "./dossier-article-workflow";
import { EXTERNAL_AI_OK } from "./dossier-materials";
import { findTalkCopies } from "./talk-copy";

/**
 * 題と本文だけを見て、スナップのひとことを書かせる。「AI に書き直してもらう」と、公開中の記事にまとめて書く CLI が使う。
 * 新しい記事では、本文の下書きと同じ返事で書くので、ここは呼ばない (`AiPrompt.hitokotoRule`)。
 */
const Answer = z.object({
  evidence: z.string().describe("ひとことの根拠にした、本文の 1 文。「なし」なら、決め手になった 1 文"),
  hitokoto: z.string().describe(`ひとこと。または「${HITOKOTO_NONE}」`),
  concern: z.string().describe("題とひとことだけを読んだ人が誤解しそうなこと・「なし」にした理由を短く。無ければ空"),
});

export interface HitokotoDraft {
  /** "" = なし。null = 長すぎるなどで使えない答え */
  hitokoto: string | null;
  raw: string;
  evidence: string;
  concern: string;
  /** 残ったトークの写し。null は確かめられなかった */
  copies: TalkCopy[] | null;
  model: string;
  usage: AiUsage;
  requests: number;
}

/** 短い返事なので、本文の下書きより早く諦める (やり直しと言い直しを入れても画面の制限時間に収める) */
const TIMEOUT_MS = 25_000;

const FOOTNOTE = new RegExp(FOOTNOTE_SOURCE, "gu");

export function hitokotoPrompt(title: string, body: string): Pick<AiPrompt, "system" | "user"> {
  return {
    system: [`日向坂46・坂井新奈のアーカイブサイト「世界新奈」の記事に、短い「ひとこと」を付けます。題と本文だけを見て書きます。\n\n${HITOKOTO_RULE}`],
    user: `題: ${title}\n\n本文:\n${body.replace(FOOTNOTE, "").trim()}`,
  };
}

/** 1 本分を書かせる。費用の申告は呼び出し側がする。失敗は `ArticleAiError` */
export async function draftHitokoto(user: { clearance: string }, a: { title: string; body: string; assetIds: readonly string[] }): Promise<HitokotoDraft> {
  let last: z.infer<typeof Answer> = { evidence: "", hitokoto: "", concern: "" };
  const r = await generateWithoutTalkCopies(
    { ...hitokotoPrompt(a.title, a.body), included: 0, truncated: 0 },
    ARTICLE_MERGE_AI_MODEL,
    (d) => findTalkCopies(user, d.body, { assetIds: a.assetIds, baseline: a.title }),
    async (prompt, model, options) => {
      const { value, ...rest } = await askStructured(Answer, prompt, model ?? ARTICLE_MERGE_AI_MODEL, "ひとこと", { ...options, timeoutMs: Math.min(options?.timeoutMs ?? TIMEOUT_MS, TIMEOUT_MS) });
      last = value;
      return { draft: { body: value.hitokoto, tags: [], title: null, date: null, dateDisplay: null }, ...rest };
    },
  );
  return {
    hitokoto: hitokotoFromAi(r.draft.body),
    raw: r.draft.body,
    evidence: last.evidence.trim(),
    concern: last.concern.trim(),
    copies: r.copies,
    model: r.model,
    usage: r.usage,
    requests: r.requests,
  };
}

/** `/costs` への申告。失敗しても書いたものは返す (払った分を捨てない) */
async function reportHitokotoUsage(d: Pick<HitokotoDraft, "model" | "usage" | "requests">): Promise<number | null> {
  try {
    return (await recordUsage({ provider: "anthropic", model: d.model, feature: ARTICLE_AI_FEATURE, ...d.usage, requests: d.requests })).costUsd;
  } catch (e) {
    console.error("[article-hitokoto-ai] recordUsage failed", e);
    return null;
  }
}

/** 保存した記事か、まだ記事の無い企画 */
export type HitokotoTarget = { shortId: string } | { dossierId: string };
export type SuggestHitokotoResult = { ok: true; hitokoto: string; concern: string } | { ok: false; error: string };

type Actor = Parameters<typeof getDossierArticleWorkflow>[0];

/** トークの写しを探す相手 (記事の出典と企画の素材)。書かせてよくなければ理由 */
async function talkScope(user: Actor, target: HitokotoTarget): Promise<{ assetIds: string[] } | { error: string }> {
  if ("dossierId" in target) {
    const w = await getDossierArticleWorkflow(user, target.dossierId);
    if (!w) return { error: "企画が見つかりません" };
    if (!w.editable) return { error: "この企画を編集する権限がありません" };
    if (!EXTERNAL_AI_OK.has(w.dossier.classification)) return { error: "この企画は AI に渡せません" };
    const items = await withSession(user, (tx) => tx.dossierItem.findMany({ where: { dossierId: target.dossierId, assetId: { not: null } }, select: { assetId: true } }));
    return { assetIds: items.flatMap((i) => i.assetId ?? []) };
  }
  const a = await prisma.article.findUnique({ where: { shortId: target.shortId }, select: { id: true, dossierId: true } });
  if (!a) return { error: "記事が見つかりません" };
  // 企画が見えない人でも、AI に渡してよい企画かは確かめる (返すのは理由だけ)
  const dossier = a.dossierId ? await prismaInternal.dossier.findUnique({ where: { id: a.dossierId }, select: { classification: true } }) : null;
  if (dossier && !EXTERNAL_AI_OK.has(dossier.classification)) return { error: "この記事の企画は AI に渡せません" };
  const [sources, items] = await withSession(user, async (tx) => [
    await tx.articleSource.findMany({ where: { articleId: a.id, assetId: { not: null } }, select: { assetId: true } }),
    a.dossierId ? await tx.dossierItem.findMany({ where: { dossierId: a.dossierId, assetId: { not: null } }, select: { assetId: true } }) : [],
  ]);
  return { assetIds: [...sources, ...items].flatMap((x) => x.assetId ?? []) };
}

const MAX_BODY = 20_000;

/** 編集中の題と本文から書き直させる。保存はしない */
export async function suggestHitokoto(user: Actor, target: HitokotoTarget, input: { type: string; title: string; body: string }): Promise<SuggestHitokotoResult> {
  if (!hasHitokotoField(input.type)) return { ok: false, error: "ひとことはスナップだけに付けます" };
  if (!input.body.trim()) return { ok: false, error: "本文を書いてから押してください" };
  if (input.body.length > MAX_BODY) return { ok: false, error: `本文が長すぎます（${MAX_BODY} 字まで）` };
  if (!isArticleAiConfigured()) return { ok: false, error: "AI が使えません（ANTHROPIC_API_KEY が未設定です）" };
  const scope = await talkScope(user, target);
  if ("error" in scope) return { ok: false, error: scope.error };
  let d: HitokotoDraft;
  try {
    d = await draftHitokoto(user, { title: input.title.slice(0, 200), body: input.body, assetIds: scope.assetIds });
  } catch (e) {
    if (e instanceof ArticleAiError) return { ok: false, error: e.message };
    throw e;
  }
  const costUsd = await reportHitokotoUsage(d);
  await logAudit({
    actorId: user.id,
    action: "article.hitokoto.ai",
    targetType: "dossierId" in target ? "Dossier" : "Article",
    targetId: "dossierId" in target ? target.dossierId : target.shortId,
    metadata: { model: d.model, ...d.usage, costUsd, requests: d.requests, talkCopies: d.copies?.length ?? null },
  }).catch((e: unknown) => console.error("[article-hitokoto-ai] logAudit failed", e));
  if (!d.copies) return { ok: false, error: "トークの文の写しが無いかを確かめられませんでした。もう一度押してください" };
  if (d.copies.length) return { ok: false, error: "トークの文とほぼ同じになったので、使えません。自分で書いてください" };
  if (d.hitokoto === null) return { ok: false, error: "AI の答えが長すぎて使えませんでした。もう一度押すか、自分で書いてください" };
  return { ok: true, hitokoto: d.hitokoto, concern: d.concern.slice(0, 200) };
}
