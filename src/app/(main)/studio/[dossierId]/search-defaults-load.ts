import { withClearance } from "@/lib/db";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { toJstDateOnly } from "@/lib/utils";
import { outingSearchDefaults, type StudioSearchDefaults } from "./search-defaults";

/**
 * おでかけの検索の既定を読む。素材のアセットに紐づく人物 (AssetEntity。保護テーブルなので withClearance) を 1 回で引く。
 * 人物は place ではないので `entityClearanceWhere` は要らない
 */
export async function loadOutingSearchDefaults(
  clearance: string,
  materials: { asset: { id: string; date: string | null } | null }[]
): Promise<StudioSearchDefaults | null> {
  const assets = materials.flatMap((m) => (m.asset ? [m.asset] : []));
  if (assets.length === 0) return null;
  const links = await withClearance(clearance, (tx) =>
    tx.assetEntity.findMany({
      where: { assetId: { in: [...new Set(assets.map((a) => a.id))] }, entity: { type: "person" } },
      select: { assetId: true, entity: { select: { id: true, canonicalName: true } } },
    })
  );
  return outingSearchDefaults(
    assets.map((a) => ({
      date: a.date ? toJstDateOnly(new Date(a.date)) : null,
      people: links.filter((l) => l.assetId === a.id).map((l) => ({ id: l.entity.id, name: l.entity.canonicalName })),
    })),
    NINA_ENTITY_ID
  );
}
