/** 素材を動画のページ (`/watch`) のまとまりに入れる・外す。印は、まとまりごとのタグ 1 つ (docs/watch-design.md) */
import { withClearance } from "@/lib/db";
import { logAudit } from "@/lib/domain/audit";
import { normalizeText } from "@/lib/utils";
import { TAGGED_GROUPS, tagChange, type WatchGroupKey } from "@/lib/watch/groups";

/** `key` のタグを付け、ほかのまとまりのタグを外す。null なら外すだけ。見えない素材・動画でない素材は false */
export function setWatchGroup(user: { id: string; clearance: string }, assetId: string, key: WatchGroupKey | null): Promise<boolean> {
  return withClearance(user.clearance, async (tx) => {
    const asset = await tx.asset.findUnique({
      where: { id: assetId },
      select: { kind: true, entities: { where: { entity: { type: "tag", canonicalName: { in: TAGGED_GROUPS.map((g) => g.tag) } } }, select: { entityId: true, entity: { select: { canonicalName: true } } } } },
    });
    if (asset?.kind !== "video") return false;
    const { add, remove } = tagChange(asset.entities.map((e) => e.entity.canonicalName), key);
    const gone = asset.entities.filter((e) => remove.includes(e.entity.canonicalName)).map((e) => e.entityId);
    if (!add && gone.length === 0) return true;
    if (gone.length > 0) await tx.assetEntity.deleteMany({ where: { assetId, entityId: { in: gone } } });
    if (add) {
      const { id: entityId } = await tx.entity.upsert({
        where: { type_canonicalName: { type: "tag", canonicalName: add } },
        create: { type: "tag", canonicalName: add, normalizedName: normalizeText(add) },
        update: {},
      });
      await tx.assetEntity.createMany({ data: [{ assetId, entityId }], skipDuplicates: true });
    }
    await logAudit({ actorId: user.id, action: "asset.watch_group", targetType: "Asset", targetId: assetId, metadata: { add, remove } }, tx);
    return true;
  });
}
