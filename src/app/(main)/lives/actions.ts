"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import { invalidateDossiers, invalidateEntities } from "@/lib/cache";
import {
  applyMaterials,
  countReports,
  createLive,
  deleteLive,
  getLive,
  liveExcerptTarget,
  refetchReports,
  replacePerformanceSetlist,
  replaceSetlist,
  updateLive,
  type SetlistInput,
  type SetlistItemInput,
  type SetlistSource,
} from "@/lib/domain/lives";
import { previewArticle, restoreExclusions, saveArticle } from "@/lib/domain/article-generate";
import { applyExcerpts, proposeExcerptsForDossier } from "@/lib/domain/excerpts";
import { generateSketch, saveSketchCrops, selectSketch } from "@/lib/domain/live-sketch";
import { previewSuSetlist } from "@/lib/domain/live-su";
import { listSongParticipation } from "@/lib/domain/songs";
import { CreateLiveSchema, PerformanceSetlistSchema, SetlistSchema, UpdateLiveSchema } from "@/lib/live/api";
import {
  ApplyExcerptsSchema,
  ExclusionKeysSchema,
  GenerateLiveSketchSchema,
  MAX_MATERIALS_PER_APPLY,
  SketchCropsSchema,
} from "@/lib/meetgreet/api";
import type { ApplyExcerptInput } from "@/lib/meetgreet/types";
import { DEFAULT_ARCHIVE_MAX_TWEETS, MIN_REPORT_FETCH } from "@/lib/twitter/x-cost";
import { formatZodError } from "@/lib/zod-error";

const requireMember = () => requireRole(["admin", "member"]);

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function createLiveAction(input: {
  name: string;
  note: string;
  entityId?: string;
  performances: SetlistInput["performances"];
  commonSongs: string[];
}) {
  const user = await requireMember();
  // Server Action も公開された口なので REST と同じスキーマを通す
  const parsed = CreateLiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const { id } = await createLive(user, parsed.data);
    invalidateDossiers();
    invalidateEntities();
    revalidatePath("/lives", "layout");
    revalidatePath("/studio");
    revalidatePath("/repo");
    return { ok: true as const, id };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function updateLiveAction(
  id: string,
  input: { name?: string; note?: string; reportTags?: string[]; reportMinLikes?: number | null; rebuildReportQuery?: boolean; extraSketchPrompt?: string }
) {
  const user = await requireMember();
  const parsed = UpdateLiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const row = await updateLive(user, id, parsed.data);
    revalidatePath(`/lives/${id}`);
    revalidatePath("/lives", "layout");
    // ハッシュタグを変えると収集の条件も変わる
    if (parsed.data.reportTags !== undefined || parsed.data.reportMinLikes !== undefined || parsed.data.rebuildReportQuery) {
      revalidatePath("/repo");
      if (row.repoCollectionId) revalidatePath(`/repo/${row.repoCollectionId}`);
    }
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function replaceSetlistAction(id: string, input: SetlistInput) {
  const user = await requireMember();
  const parsed = SetlistSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const result = await replaceSetlist(user, live, parsed.data);
    revalidatePath(`/lives/${id}`);
    revalidatePath("/lives", "layout");
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function replacePerformanceSetlistAction(
  id: string,
  performanceId: string,
  items: SetlistItemInput[],
  source: SetlistSource
) {
  const user = await requireMember();
  // Server Action も公開された口なので公演 ID も型を確かめる (文字列以外は Prisma の生のエラーになる)
  if (typeof performanceId !== "string" || !performanceId) return { ok: false as const, error: "公演が指定されていません" };
  const parsed = PerformanceSetlistSchema.safeParse({ items, source });
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const result = await replacePerformanceSetlist(user, live, performanceId, parsed.data.items, parsed.data.source);
    revalidatePath(`/lives/${id}`);
    revalidatePath("/lives", "layout");
    revalidatePath("/songs");
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/**
 * 公演のセトリを Sakamichi Universe から組んで返す (保存はしない。画面で確かめてから保存する)。
 * 同じ日に複数あって選べなければ候補を返すので、starttime を付けて呼び直す
 */
export async function loadSuSetlistAction(id: string, performanceId: string, starttime?: string) {
  const user = await requireMember();
  if (typeof performanceId !== "string" || !performanceId) return { ok: false as const, error: "公演が指定されていません" };
  if (starttime !== undefined && (typeof starttime !== "string" || !/^\d{2}:\d{2}:\d{2}$/.test(starttime))) {
    return { ok: false as const, error: "開演時刻が不正です" };
  }
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const perf = live.performances.find((p) => p.id === performanceId);
    if (!perf) throw new Error("公演が見つかりません");
    const res = await previewSuSetlist(
      { ...perf, current: { songs: [...live.commonSongs, ...perf.songs], centerSongs: perf.centerSongs } },
      await listSongParticipation(),
      { starttime }
    );
    if (!res.ok) {
      const candidates = res.candidates.map((c) => ({ starttime: c.starttime, title: c.title }));
      if (res.reason === "ambiguous") return { ok: false as const, error: "同じ日のライブが複数あります。選んでください", candidates };
      if (res.reason === "empty") return { ok: false as const, error: "Sakamichi Universe にまだセトリがありません" };
      return { ok: false as const, error: `Sakamichi Universe に ${perf.date} のライブが見つかりません` };
    }
    return { ok: true as const, liveTitle: res.live.title, rows: res.rows, source: res.source };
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
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const result = await applyMaterials(user, live, assetIds);
    invalidateDossiers();
    revalidatePath(`/lives/${id}`);
    revalidatePath(`/studio/${live.dossierId}`, "layout");
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function deleteLiveAction(id: string) {
  const user = await requireMember();
  try {
    await deleteLive(user, id);
    revalidatePath("/lives", "layout");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

// --- X レポ / 抜粋 / スケッチ (#150。ミーグリと同じ部品を使う) ---

/** 集めずに件数だけ数える。集めたときの費用の目安を出すため */
export async function countReportsAction(id: string) {
  const user = await requireMember();
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    return await countReports(user, live);
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** `max` は取る件数の上限 (省くと 1,000 件) */
export async function refetchReportsAction(id: string, max?: number) {
  const user = await requireMember();
  try {
    if (max !== undefined && (!Number.isInteger(max) || max < MIN_REPORT_FETCH || max > DEFAULT_ARCHIVE_MAX_TWEETS)) {
      throw new Error(`上限は ${MIN_REPORT_FETCH}〜${DEFAULT_ARCHIVE_MAX_TWEETS} 件で入れてください`);
    }
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const outcome = await refetchReports(user, live, max);
    revalidatePath(`/lives/${id}`);
    revalidatePath("/lives", "layout");
    if (live.repoCollectionId) revalidatePath(`/repo/${live.repoCollectionId}`);
    revalidatePath("/repo");
    return outcome.ok
      ? { ok: true as const, ...outcome.result }
      : { ok: false as const, error: outcome.error };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function proposeExcerptsAction(id: string) {
  const user = await requireMember();
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const blogs = await proposeExcerptsForDossier(user, liveExcerptTarget(live));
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
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const result = await applyExcerpts(user, liveExcerptTarget(live), parsed.data.inputs);
    invalidateDossiers();
    revalidatePath(`/lives/${id}`);
    revalidatePath(`/studio/${live.dossierId}`, "layout");
    return { ok: true as const, ...result };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function generateSketchAction(
  id: string,
  options: { assetIds: string[]; refKeys?: string[]; frameIds?: string[]; revisionOf?: string; revisionNote?: string }
) {
  const user = await requireMember();
  const parsed = GenerateLiveSketchSchema.safeParse(options);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const { candidates } = await generateSketch(user, live, parsed.data);
    revalidatePath(`/lives/${id}`);
    return { ok: true as const, candidates };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function saveSketchCropsAction(
  id: string,
  changes: Record<string, { x: number; y: number; w: number; h: number } | null>
) {
  const user = await requireMember();
  const parsed = SketchCropsSchema.safeParse(changes);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const crops = await saveSketchCrops(user, live, parsed.data);
    revalidatePath(`/lives/${id}`);
    return { ok: true as const, crops };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** スケッチの追加指示だけを保存する (生成の直前に SketchStep が呼ぶ) */
export async function saveExtraSketchPromptAction(id: string, extra: string) {
  return updateLiveAction(id, { extraSketchPrompt: extra });
}

export async function selectSketchAction(id: string, key: string) {
  const user = await requireMember();
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    await selectSketch(user, live, key);
    revalidatePath(`/lives/${id}`);
    revalidatePath("/lives", "layout");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

// --- 記事の生成 (#151。ミーグリ #109 と同じ入口) ---

export async function previewArticleAction(id: string, extraExclude: string[] = []) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(extraExclude);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const preview = await previewArticle(user, { kind: "live", live }, parsed.data);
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
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const restored = await restoreExclusions(user, { kind: "live", live }, parsed.data);
    revalidatePath(`/lives/${id}`);
    return { ok: true as const, restored };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function saveArticleAction(id: string, expectedDigest?: string, exclude: string[] = []) {
  const user = await requireMember();
  const parsed = ExclusionKeysSchema.safeParse(exclude);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    const live = await getLive(user, id);
    if (!live) throw new Error("見つかりません");
    const result = await saveArticle(user, { kind: "live", live }, expectedDigest, parsed.data);
    if (!result.ok) return { ok: false as const, error: result.error };
    revalidatePath(`/lives/${id}`);
    revalidatePath("/lives", "layout");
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
