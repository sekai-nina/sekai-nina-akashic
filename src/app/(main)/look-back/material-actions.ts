"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import { MaterialProgressInputError, MaterialProgressPermissionError, setMaterialClipProgress, setVideoClipProgress } from "@/lib/domain/material-clip-progress";
import { isMaterialSourceKey } from "@/lib/clip-progress/material-items";

/** 素材の「クリップし切った」を、1 つの観点に付け外しする */
export async function setMaterialClipProgressAction(
  sourceKey: string, itemKey: string, done: boolean, viewpointId: string,
): Promise<SaveResult> {
  const user = await requireRole(["admin", "member"]);
  if (!isMaterialSourceKey(sourceKey) || typeof itemKey !== "string" || !itemKey || itemKey.length > 4096 ||
    typeof done !== "boolean" || typeof viewpointId !== "string" || !viewpointId) {
    return { ok: false, error: "素材の指定が不正です" };
  }
  return save(() => setMaterialClipProgress(user, sourceKey, itemKey, done, viewpointId));
}

/** 動画の「クリップし切った」。どの素材の印になるかは、サーバーで動画から決める (docs/look-back-design.md) */
export async function setVideoClipProgressAction(assetId: string, done: boolean, viewpointId: string): Promise<SaveResult> {
  const user = await requireRole(["admin", "member"]);
  return save(() => setVideoClipProgress(user, assetId, done, viewpointId));
}

type SaveResult = { ok: true } | { ok: false; error: string; readOnly?: boolean };

async function save(run: () => Promise<void>): Promise<SaveResult> {
  try {
    await run();
    revalidatePath("/progress/blog");
    revalidatePath("/assets/[id]", "page");
    return { ok: true };
  } catch (error) {
    if (error instanceof MaterialProgressPermissionError) return { ok: false, error: error.message, readOnly: true };
    if (error instanceof MaterialProgressInputError) return { ok: false, error: error.message };
    // Prisma の例外は接続情報を含む可能性があるので出力しない。
    return { ok: false, error: "保存に失敗しました。画面を更新してからお試しください" };
  }
}
