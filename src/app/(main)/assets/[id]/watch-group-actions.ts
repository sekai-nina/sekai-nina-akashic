"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import { setWatchGroup } from "@/lib/domain/watch-tag";
import { backupAssetToDrive } from "@/lib/drive";
import { TAGGED_GROUPS, type WatchGroupKey } from "@/lib/watch/groups";

/** アセット詳細の「動画のページ」。まとまりに入れる・移す・外す (null) */
export async function setAssetWatchGroup(assetId: string, key: WatchGroupKey | null): Promise<{ error?: string }> {
  const user = await requireRole(["admin", "member"]);
  if (key !== null && !TAGGED_GROUPS.some((g) => g.key === key)) return { error: "選べないまとまりです" };
  if (!(await setWatchGroup(user, assetId, key))) return { error: "動画が見つかりません" };
  backupAssetToDrive(assetId).catch((err) => console.error("Asset backup to Drive failed:", err));
  revalidatePath(`/assets/${assetId}`);
  return {};
}
