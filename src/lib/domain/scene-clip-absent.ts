/**
 * 切り抜き 1 本の「坂井新奈は写っていない」(ギャラリーのビューア)。`VideoSceneFile.ninaAbsentAt` に印を置く。
 * 切り抜きは顔認識の結果を持たないので、アセット単位の「出ていない」(Asset.ninaAbsent) とは別に持つ。
 * ギャラリー・スライドショーは印のある切り抜きを出さない (src/lib/gallery/items.ts)。docs/video-scenes-design.md
 */
import { withClearance } from "@/lib/db";
import { logAudit } from "./audit";

/** 印を付ける・外す。見えない (無い・クリアランス外・mp4 でない) なら false */
export async function setSceneClipNinaAbsent(
  fileId: string,
  absent: boolean,
  userId: string,
  clearance: string
): Promise<boolean> {
  // VideoSceneFile の RLS は親の動画の classification で効くので、見えないファイルは 0 件になる
  const changed = await withClearance(clearance, async (tx) => {
    const file = await tx.videoSceneFile.findFirst({
      where: { id: fileId, mimeType: "video/mp4" },
      select: { id: true, ninaAbsentAt: true, task: { select: { assetId: true } } },
    });
    if (!file) return null;
    if (!!file.ninaAbsentAt === absent) return { assetId: file.task.assetId, changed: false };
    await tx.videoSceneFile.update({
      where: { id: fileId },
      data: absent ? { ninaAbsentAt: new Date(), ninaAbsentById: userId } : { ninaAbsentAt: null, ninaAbsentById: null },
    });
    return { assetId: file.task.assetId, changed: true };
  });
  if (!changed) return false;
  if (changed.changed) {
    await logAudit({
      actorId: userId,
      action: "scene_clip.nina_absent",
      targetType: "VideoSceneFile",
      targetId: fileId,
      metadata: { assetId: changed.assetId, absent },
    });
  }
  return true;
}
