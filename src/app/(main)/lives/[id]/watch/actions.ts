"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { saveSongClipRange, songClipDownloadUrl } from "@/lib/domain/live-song-clips";
import { chooseLiveThumb } from "@/lib/domain/live-thumbs";
import { LiveInputError } from "@/lib/domain/lives";

const RangeSchema = z.object({ headMs: z.number().int().min(0), endMs: z.number().int().min(0) }).strict();

/** 曲の頭と終わりを保存し、「要確認」を消す。人が耳で決めるものなので、ふぃたんには渡さない (`src/lib/ops/coverage.ts`) */
export async function saveSongClipRangeAction(clipId: string, range: { headMs: number; endMs: number }) {
  const user = await requireRole(["admin", "member"]);
  // Server Action も公開された口なので、型も確かめる
  const parsed = RangeSchema.safeParse(range);
  if (typeof clipId !== "string" || !clipId || !parsed.success) return { ok: false as const, error: "時刻が読めません" };
  try {
    const liveId = await saveSongClipRange(user, clipId, parsed.data);
    revalidatePath(`/lives/${liveId}/watch`);
    return { ok: true as const };
  } catch (e) {
    if (e instanceof LiveInputError) return { ok: false as const, error: e.message };
    console.error("曲の頭と終わりを保存できない:", e);
    return { ok: false as const, error: "保存できませんでした。もう一度押してください" };
  }
}

/** 動画を端末に保存するための URL。渡すのは URL だけで、動画は Vercel を通らない */
export async function songClipDownloadAction(clipId: string) {
  const user = await requireRole(["admin", "member"]);
  if (typeof clipId !== "string" || !clipId) return { ok: false as const, error: "動画が選べていません" };
  try {
    return { ok: true as const, ...(await songClipDownloadUrl(user, clipId)) };
  } catch (e) {
    if (e instanceof LiveInputError) return { ok: false as const, error: e.message };
    console.error("曲の動画の保存用の URL を作れない:", e);
    return { ok: false as const, error: "準備できませんでした。もう一度押してください" };
  }
}

/** ライブの一覧に出す絵を替える。`null` なら自動で決まる絵に戻す */
export async function chooseLiveThumbAction(liveId: string, thumbId: string | null) {
  const user = await requireRole(["admin", "member"]);
  if (typeof liveId !== "string" || !liveId || (thumbId !== null && (typeof thumbId !== "string" || !thumbId))) return { ok: false as const, error: "絵が選べていません" };
  try {
    await chooseLiveThumb(user, liveId, thumbId);
    revalidatePath(`/lives/${liveId}/watch`);
    return { ok: true as const };
  } catch (e) {
    if (e instanceof LiveInputError) return { ok: false as const, error: e.message };
    console.error("ライブの一覧の絵を替えられない:", e);
    return { ok: false as const, error: "替えられませんでした。もう一度押してください" };
  }
}
