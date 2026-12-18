"use server";

import { revalidatePath } from "next/cache";
import type { MeetGreetFormat } from "@prisma/client";
import { requireRole } from "@/lib/auth/require-role";
import { invalidateDossiers } from "@/lib/cache";
import {
  applyMaterials,
  createMeetGreet,
  deleteMeetGreet,
  getMeetGreet,
  linkReportCollection,
  refetchReports,
  updateMeetGreet,
  updateReportSearch,
  type UpdateMeetGreetInput,
} from "@/lib/domain/meetgreets";
import { applyExcerpts, proposeExcerptsForDossier } from "@/lib/domain/excerpts";
import { setMeetGreetPreview, setPreviewsFromAsset } from "@/lib/domain/meetgreet-preview";
import { setMeetGreetReportFeatured } from "@/lib/domain/meetgreet-featured";
import { parseAssetRefs, PreviewEntriesSchema, SetPreviewSchema } from "@/lib/meetgreet/preview";
import { meetGreetExcerptTarget } from "@/lib/domain/meetgreets";
import { importMeetGreets, linkArticles } from "@/lib/domain/meetgreet-import";
import {
  previewMeetGreetArticle,
  restoreMeetGreetExclusions,
  saveMeetGreetArticle,
} from "@/lib/domain/meetgreet-article-save";
import { generateSketch, saveSketchCrops, selectSketch } from "@/lib/domain/meetgreet-sketch";
import {
  ApplyExcerptsSchema,
  SketchCropsSchema,
  ExclusionKeysSchema,
  GenerateSketchSchema,
  MAX_MATERIALS_PER_APPLY,
  RecordIdSchema,
  ReportPresetSchema,
  ReportSearchSchema,
  UpdateMeetGreetSchema,
} from "@/lib/meetgreet/api";
import { canSaveAsPreset, deleteRepoPreset, saveRepoPreset } from "@/lib/domain/repo-presets";
import { formatZodError } from "@/lib/zod-error";
import type { ApplyExcerptInput } from "@/lib/meetgreet/types";

const requireMember = () => requireRole(["admin", "member"]);

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function createMeetGreetAction(input: {
  date: string;
  format: MeetGreetFormat;
  single: string;
  label: string;
  dossierId?: string;
  repoCollectionId?: string;
}) {
  const user = await requireMember();
  try {
    const { id, reused } = await createMeetGreet(user, input);
    invalidateDossiers();
    revalidatePath("/meetgreets");
    revalidatePath("/dossiers");
    revalidatePath("/repo");
    // 同じ回が既にあったときは新しく作らない (#112)。画面でもそう伝える
    return { ok: true as const, id, reused };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function updateMeetGreetAction(
  id: string,
  input: UpdateMeetGreetInput
) {
  const user = await requireMember();
  const parsed = UpdateMeetGreetSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    await updateMeetGreet(user, id, input);
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath("/meetgreets");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function applyMaterialsAction(id: string, assetIds: string[]) {
  const user = await requireMember();
  if (assetIds.length > MAX_MATERIALS_PER_APPLY) {
    return { ok: false as const, error: `一度に反映できるのは ${MAX_MATERIALS_PER_APPLY} 件までです` };
  }
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const result = await applyMaterials(user, mg, assetIds);
    invalidateDossiers();
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath(`/dossiers/${mg.dossierId}`);
    revalidatePath(`/studio/${mg.dossierId}`);
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function refetchReportsAction(id: string) {
  const user = await requireMember();
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const outcome = await refetchReports(user, mg);
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath("/meetgreets");
    if (mg.repoCollectionId) revalidatePath(`/repo/${mg.repoCollectionId}`);
    revalidatePath("/repo");
    return outcome.ok
      ? { ok: true as const, ...outcome.result }
      : { ok: false as const, error: outcome.error };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function updateReportSearchAction(id: string, input: unknown) {
  const user = await requireMember();
  try {
    const parsed = ReportSearchSchema.safeParse(input);
    if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    await updateReportSearch(user, mg, parsed.data);
    revalidatePath(`/meetgreets/${id}`);
    if (mg.repoCollectionId) revalidatePath(`/repo/${mg.repoCollectionId}`);
    revalidatePath("/repo");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function linkReportCollectionAction(id: string, collectionId: unknown) {
  const user = await requireMember();
  try {
    const parsed = RecordIdSchema.safeParse(collectionId);
    if (!parsed.success) return { ok: false as const, error: "収集を選んでください" };
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const { removedEmpty } = await linkReportCollection(user, mg, parsed.data);
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath("/meetgreets");
    revalidatePath(`/repo/${parsed.data}`);
    if (mg.repoCollectionId) revalidatePath(`/repo/${mg.repoCollectionId}`);
    revalidatePath("/repo");
    return { ok: true as const, removedEmpty };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function saveReportPresetAction(meetGreetId: string, input: unknown) {
  const user = await requireMember();
  try {
    const parsed = ReportPresetSchema.safeParse(input);
    if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
    const mg = await getMeetGreet(user, meetGreetId);
    if (!mg) throw new Error("見つかりません");
    // プリセットは internal の全員に見えるので、機密の回の条件を写さない
    if (!canSaveAsPreset(mg.classification)) {
      return { ok: false as const, error: "機密の回の条件はプリセットにできません" };
    }
    const saved = await saveRepoPreset(user, parsed.data);
    revalidatePath(`/meetgreets/${meetGreetId}`);
    return { ok: true as const, id: saved.id };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function deleteReportPresetAction(meetGreetId: string, id: unknown) {
  const user = await requireMember();
  try {
    const parsed = RecordIdSchema.safeParse(id);
    if (!parsed.success) return { ok: false as const, error: "プリセットを選んでください" };
    await deleteRepoPreset(user, parsed.data);
    revalidatePath(`/meetgreets/${meetGreetId}`);
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function deleteMeetGreetAction(id: string) {
  const user = await requireMember();
  try {
    await deleteMeetGreet(user, id);
    revalidatePath("/meetgreets");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

// --- 抜粋の提案 / スケッチ (#108) ---

export async function proposeExcerptsAction(id: string) {
  const user = await requireMember();
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const blogs = await proposeExcerptsForDossier(user, meetGreetExcerptTarget(mg));
    return { ok: true as const, blogs };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function applyExcerptsAction(id: string, inputs: ApplyExcerptInput[]) {
  const user = await requireMember();
  const parsed = ApplyExcerptsSchema.safeParse({ inputs });
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const result = await applyExcerpts(user, meetGreetExcerptTarget(mg), parsed.data.inputs);
    invalidateDossiers();
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath(`/dossiers/${mg.dossierId}`);
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function generateSketchAction(
  id: string,
  options: { assetIds: string[]; refKeys?: string[]; revisionOf?: string; revisionNote?: string }
) {
  const user = await requireMember();
  const parsed = GenerateSketchSchema.safeParse(options);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const { candidates } = await generateSketch(user, mg, parsed.data);
    revalidatePath(`/meetgreets/${id}`);
    return { ok: true as const, candidates };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 参照写真の切り抜き枠を保存する (#136)。値が null なら枠を外す */
export async function saveSketchCropsAction(
  id: string,
  changes: Record<string, { x: number; y: number; w: number; h: number } | null>
) {
  const user = await requireMember();
  const parsed = SketchCropsSchema.safeParse(changes);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const crops = await saveSketchCrops(user, mg, parsed.data);
    revalidatePath(`/meetgreets/${id}`);
    return { ok: true as const, crops };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** スケッチの追加指示だけを保存する (生成の直前に SketchStep が呼ぶ。bind で渡すため 1 引数) */
export async function saveExtraSketchPromptAction(id: string, extra: string) {
  return updateMeetGreetAction(id, { extraSketchPrompt: extra });
}

export async function selectSketchAction(id: string, key: string) {
  const user = await requireMember();
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    await selectSketch(user, mg, key);
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath("/meetgreets");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 過去のドシエを取り込む (#118) */
export async function importMeetGreetsAction(dossierIds: string[]) {
  const user = await requireMember();
  if (dossierIds.length === 0 || dossierIds.length > 200) {
    return { ok: false as const, error: "取り込む件数が不正です" };
  }
  try {
    const result = await importMeetGreets(user, dossierIds);
    invalidateDossiers();
    revalidatePath("/meetgreets");
    revalidatePath("/meetgreets/import");
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

// --- 記事の生成 (#109) ---

export async function previewArticleAction(id: string, extraExclude: string[] = []) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(extraExclude);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const keys = parsed.data;
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const preview = await previewMeetGreetArticle(user, { ...mg, format: mg.format }, keys);
    return { ok: true as const, preview };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 「今後足さない」を取り消す (#134) */
export async function restoreExclusionsAction(id: string, keys: string[]) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(keys);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const restored = await restoreMeetGreetExclusions(user, { ...mg, format: mg.format }, parsed.data);
    revalidatePath(`/meetgreets/${id}`);
    return { ok: true as const, restored };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function saveArticleAction(
  id: string,
  expectedDigest?: string,
  exclude: string[] = []
) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(exclude);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const keys = parsed.data;
    const mg = await getMeetGreet(user, id);
    if (!mg) throw new Error("見つかりません");
    const result = await saveMeetGreetArticle(
      user,
      { ...mg, format: mg.format },
      expectedDigest,
      keys
    );
    if (!result.ok) return { ok: false as const, error: result.error };
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath("/meetgreets");
    revalidatePath("/articles");
    return {
      ok: true as const,
      mode: result.mode,
      shortId: result.shortId,
      added: result.added,
      sources: result.sources,
    };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 過去の記事を MeetGreet に紐づける (#109) */
export async function linkArticlesAction(meetGreetIds: string[]) {
  const user = await requireMember();
  if (meetGreetIds.length === 0 || meetGreetIds.length > 200) {
    return { ok: false as const, error: "件数が不正です" };
  }
  try {
    const result = await linkArticles(user, meetGreetIds);
    revalidatePath("/meetgreets");
    revalidatePath("/meetgreets/import");
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 予告コーデと出典を書き換える (#203)。出典はアセットの ID か URL を改行区切りで */
export async function setMeetGreetPreviewAction(id: string, input: { outfit: string; sources: string }) {
  const user = await requireMember();
  const parsed = SetPreviewSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    await setMeetGreetPreview(user, id, { outfit: input.outfit, sourceAssetIds: parseAssetRefs(input.sources) });
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath("/meetgreets");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** アセットページから、開催予定の回にまとめて予告を書く (#203) */
export async function setPreviewsFromAssetAction(
  assetId: string,
  entries: { meetGreetId: string; outfit: string }[]
) {
  const user = await requireMember();
  const parsed = PreviewEntriesSchema.safeParse(entries);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const res = await setPreviewsFromAsset(user, assetId, parsed.data);
    revalidatePath(`/assets/${assetId}`);
    revalidatePath("/meetgreets");
    for (const e of entries) revalidatePath(`/meetgreets/${e.meetGreetId}`);
    return { ok: true as const, ...res };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** レポの「ミーグリページに出す」(記事本文の `![rep]`) を付け外しする (#210) */
export async function setReportFeaturedAction(id: string, tweetId: string, on: boolean) {
  const user = await requireMember();
  if (!/^\d{1,25}$/.test(tweetId)) return { ok: false as const, error: "ツイート ID が不正です" };
  try {
    await setMeetGreetReportFeatured(user, id, tweetId, on === true);
    revalidatePath(`/meetgreets/${id}`);
    revalidatePath("/meetgreets");
    revalidatePath("/articles", "layout");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}
