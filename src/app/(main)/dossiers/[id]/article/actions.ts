"use server";

import { spaceFigures } from "@/lib/articles/body-images";
import { invalidateDossiers } from "@/lib/cache";
import { requireDossierArticleWorkflow, type DossierArticleWorkflow } from "@/lib/domain/dossier-article-workflow";
import { revalidatePath } from "next/cache";
import { ArticleTemplate, Prisma } from "@prisma/client";
import * as z from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { previewArticle, proposeMerge, restoreExclusions, saveArticle, saveMerge } from "@/lib/domain/article-generate";
import { getDossierForArticle, setDossierTemplate } from "@/lib/domain/dossier-article";
import { AiDraftSchema, ExclusionKeysSchema } from "@/lib/meetgreet/api";
import type { AiDraft } from "@/lib/article-workflow/templates";
import type { PlaceCardChoice } from "@/lib/article-workflow/place-cards";
import { PLACES_CHANGED } from "@/lib/article-workflow/templates/outing";
import type { ExtraSourceInput } from "@/lib/article-workflow/extra-sources";
import { BODY_MAX_LENGTH } from "@/lib/articles/edit";
import { formatZodError } from "@/lib/zod-error";

const requireMember = () => requireRole(["admin", "member"]);

/**
 * 画面に返すエラー文。DB の内部エラー (トランザクションの時間切れ・接続切れなど) は英語のまま画面に出さず、
 * ログに残して日本語で返す。入力の誤りなどこちらで投げた日本語の文はそのまま
 */
function errorMessage(e: unknown): string {
  if (
    e instanceof Prisma.PrismaClientKnownRequestError ||
    e instanceof Prisma.PrismaClientUnknownRequestError ||
    e instanceof Prisma.PrismaClientInitializationError ||
    e instanceof Prisma.PrismaClientRustPanicError
  ) {
    console.error("[dossier-article] DB エラー", e);
    return "データベースが混み合っていて読み込めませんでした。少し待って、もう一度お試しください";
  }
  return e instanceof Error ? e.message : String(e);
}

const TemplateSchema = z.enum(ArticleTemplate);

/** 画面で書いた本文。AI の下書きより長く書ける (コラム)。上限は記事の編集と同じ */
const WrittenDraftSchema = AiDraftSchema.extend({ body: z.string().max(BODY_MAX_LENGTH) });

/** 作る前の本文で足した出典。アセットが見えるか・公開してよいかは保存で確かめる (`addAssetToArticle` / `applyArticleSource`) */
const ExtraSourcesSchema = z
  .array(
    z
      .object({
        no: z.number().int().min(1).max(999),
        // null = URL だけの出典 (ふぃたんがネットで見つけたページ)
        assetId: z.string().regex(/^[a-z0-9]{10,40}$/).nullable(),
        label: z.string().trim().min(1).max(300),
        url: z.string().max(2000).regex(/^https?:\/\//).nullable(),
      })
      .refine((s) => s.assetId || s.url, "出典の URL がありません")
  )
  .max(50);

function revalidateWorkflow(workflow: DossierArticleWorkflow, shortId?: string) {
  invalidateDossiers();
  revalidatePath(`/studio/${workflow.dossier.id}`, "layout");
  revalidatePath(`/dossiers/${workflow.dossier.id}/article`);
  revalidatePath("/articles");
  if (shortId) revalidatePath(`/articles/${shortId}`);
  if (workflow.preparation) {
    revalidatePath(workflow.preparation.href);
    revalidatePath(workflow.preparation.kind === "meetgreet" ? "/meetgreets" : "/lives/work");
  }
}

/** テンプレートを決める (#170)。器を持たないドシエだけ */
export async function setTemplateAction(dossierId: string, template: string) {
  const user = await requireMember();
  const parsed = TemplateSchema.safeParse(template);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const dossier = await getDossierForArticle(user, dossierId);
    if (!dossier) throw new Error("企画が見つかりません");
    await setDossierTemplate(user, dossier, parsed.data);
    revalidatePath(`/dossiers/${dossierId}/article`);
    revalidatePath(`/studio/${dossierId}`, "layout");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/**
 * 差分を見せる。`articleId` は追記先 (ドシエに記事が 2 本以上あるときだけ要る。
 * 画面は `?article=` で選ぶ)
 */
export async function previewDossierArticleAction(
  dossierId: string,
  articleId: string | null,
  extraExclude: string[] = []
) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(extraExclude);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const workflow = await requireDossierArticleWorkflow(user, dossierId, articleId);
    const preview = await previewArticle(user, workflow.target, parsed.data);
    return { ok: true as const, preview };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/**
 * 作業台の下書き: 本文を AI が書くテンプレートの新規作成で、下書き (`skeleton` なら AI を呼ばない骨組み) を返す。
 * 記事には書かない。人がエディタで直してから `saveDossierArticleAction` で作る
 */
export async function previewDossierDraftAction(dossierId: string, skeleton: boolean) {
  const user = await requireMember();
  try {
    const workflow = await requireDossierArticleWorkflow(user, dossierId, null);
    if (workflow.articleId) return { ok: false as const, error: "記事がもうあります。画面を読み直してください" };
    const preview = await previewArticle(user, workflow.target, [], { skeleton: skeleton === true });
    return { ok: true as const, preview };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 「今後足さない」を取り消す (#134) */
export async function restoreDossierExclusionsAction(
  dossierId: string,
  articleId: string | null,
  keys: string[]
) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(keys);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const workflow = await requireDossierArticleWorkflow(user, dossierId, articleId);
    const restored = await restoreExclusions(user, workflow.target, parsed.data);
    revalidateWorkflow(workflow, workflow.article?.shortId);
    return { ok: true as const, restored };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

const PlaceNamesSchema = z.array(z.string().max(500)).max(200);
const PlaceCardChoiceSchema = z.object({ shown: PlaceNamesSchema, skip: PlaceNamesSchema });

export async function saveDossierArticleAction(
  dossierId: string,
  articleId: string | null,
  expectedDigest?: string,
  exclude: string[] = [],
  /** プレビューが返した AI の下書き (#171)。null は骨組みだけ */
  aiDraft?: AiDraft | null,
  /** 作業台で人が読んで直した下書き (確認済みで作る) */
  reviewed = false,
  /** 作る前の本文で足した出典 (作業台の「メモ」「動画を見る」の動画など)。本文の ^[no] はこの番号で書かれている */
  extraSources: ExtraSourceInput[] = [],
  /** おでかけの場所のカード: 画面で見せた場所と、人が「入れない」にした場所 */
  placeCards?: PlaceCardChoice
) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(exclude);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  const extras = ExtraSourcesSchema.safeParse(extraSources);
  if (!extras.success) return { ok: false as const, error: formatZodError(extras.error) };
  const cards = PlaceCardChoiceSchema.optional().safeParse(placeCards);
  if (!cards.success) return { ok: false as const, error: formatZodError(cards.error) };
  const draft = aiDraft === undefined ? undefined : WrittenDraftSchema.nullable().safeParse(aiDraft);
  if (draft && !draft.success) return { ok: false as const, error: formatZodError(draft.error) };
  try {
    const workflow = await requireDossierArticleWorkflow(user, dossierId, articleId);
    const result = await saveArticle(
      user,
      workflow.target,
      expectedDigest,
      parsed.data,
      draft?.data,
      { reviewed: reviewed === true, extraSources: extras.data, placeCards: cards.data }
    );
    if (!result.ok) return { ok: false as const, error: result.error };
    revalidateWorkflow(workflow, result.shortId);
    return {
      ok: true as const,
      mode: result.mode,
      shortId: result.shortId,
      added: result.added,
      sources: result.sources,
    };
  } catch (e) {
    // いまの場所を案内に出し直す (別の画面で場所を足した・消したとき)
    if (e instanceof Error && e.message === PLACES_CHANGED) revalidatePath(`/studio/${dossierId}`, "layout");
    return { ok: false as const, error: errorMessage(e) };
  }
}

/**
 * AI に、新しい素材を既存の本文へ組み込んだ案を作らせる (#275)。記事には書かない (費用はかかる)。
 * `manual` は AI を呼ばず、足す前の本文をそのまま返す (人が書く)
 */
export async function proposeMergeAction(dossierId: string, articleId: string | null, manual = false) {
  const user = await requireMember();
  try {
    const workflow = await requireDossierArticleWorkflow(user, dossierId, articleId);
    return await proposeMerge(user, workflow.target, { manual: manual === true });
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

const MergeBodySchema = z.string().min(1).max(200_000);

/** 人が直した組み込みの案を保存する (#275) */
export async function saveMergeAction(dossierId: string, articleId: string | null, digest: string, body: string) {
  const user = await requireMember();
  const parsed = MergeBodySchema.safeParse(body);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const workflow = await requireDossierArticleWorkflow(user, dossierId, articleId);
    const result = await saveMerge(user, workflow.target, digest, spaceFigures(parsed.data));
    if (result.ok) revalidateWorkflow(workflow, result.shortId);
    return result;
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}
