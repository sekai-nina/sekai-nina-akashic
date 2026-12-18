"use server";

import { requireRole } from "@/lib/auth/require-role";
import { invalidateAssets } from "@/lib/cache";
import { markNinaAbsent, undoNinaAbsent, type NinaAbsentUndo } from "@/lib/domain/nina-appearance";
import { isNinaAppearance } from "@/lib/nina";
import { setSceneClipNinaAbsent } from "@/lib/domain/scene-clip-absent";

/**
 * ギャラリーのビューアの「坂井新奈は写っていない」。アセット詳細の「出ていない」と同じ仕組み (Asset.ninaAbsent) で、
 * 自動で付けた坂井新奈の顔は確認待ちに戻り、顔認識が付けたタグも外れる。一覧・スライドショーからはすぐ外れる
 * (読むときに ninaAbsent を落とす。src/lib/gallery/items.ts)。取り消し用の控えを返す
 */
export async function markGalleryNinaAbsent(assetId: string): Promise<{ error?: string; undo?: NinaAbsentUndo }> {
  const user = await requireRole(["admin", "member"]);
  if (typeof assetId !== "string" || !assetId) return { error: "不正なアセットです" };
  const undo = await markNinaAbsent(assetId, user.id, user.clearance);
  if (!undo) return { error: "アセットが見つかりません" };
  invalidateAssets();
  return { undo };
}

/** 「写っていない」を取り消す (押す前の状態に戻す) */
export async function undoGalleryNinaAbsent(assetId: string, undo: NinaAbsentUndo): Promise<{ error?: string }> {
  const user = await requireRole(["admin", "member"]);
  if (
    typeof assetId !== "string" ||
    !undo ||
    !isNinaAppearance(undo.before) ||
    !(undo.removedRoleLabel === null || (typeof undo.removedRoleLabel === "string" && undo.removedRoleLabel.length <= 100)) ||
    !Array.isArray(undo.pendedFaceIds) ||
    !undo.pendedFaceIds.every((id) => typeof id === "string")
  ) {
    return { error: "不正な取り消しです" };
  }
  const r = await undoNinaAbsent(assetId, undo, user.id, user.clearance);
  if (!r) return { error: "アセットが見つかりません" };
  invalidateAssets();
  return {};
}

/** 切り抜き 1 本だけを「坂井新奈は写っていない」にする・取り消す (元動画のほかの切り抜きはそのまま) */
export async function setGalleryClipNinaAbsent(fileId: string, absent: boolean): Promise<{ error?: string }> {
  const user = await requireRole(["admin", "member"]);
  if (typeof fileId !== "string" || !fileId || typeof absent !== "boolean") return { error: "不正な切り抜きです" };
  const ok = await setSceneClipNinaAbsent(fileId, absent, user.id, user.clearance);
  if (!ok) return { error: "切り抜きが見つかりません" };
  return {};
}
