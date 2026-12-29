import type { ClearanceLevel } from "@prisma/client";
import { withClearance } from "@/lib/db";

/** 文の素材 (ブログなど) に添えられた写真のサムネイル。1 件につき先頭の数枚だけ。見えない機密の写真は RLS が落とす */
export async function listChildThumbnails(ids: string[], clearance: ClearanceLevel, max = 4): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const rows = await withClearance(clearance, (tx) =>
    tx.assetRelation.findMany({
      where: { sourceId: { in: ids }, relationType: "parent_child", target: { kind: "image", thumbnailUrl: { not: null } } },
      select: { sourceId: true, target: { select: { thumbnailUrl: true } } },
      orderBy: { sortOrder: "asc" },
    }),
  );
  for (const r of rows) {
    // サムネイルがまだ無いもの (元の画像を関数が中継する URL) は出さない
    if (r.target.thumbnailUrl?.startsWith("/api/")) continue;
    const list = map.get(r.sourceId) ?? [];
    if (list.length < max && r.target.thumbnailUrl) map.set(r.sourceId, [...list, r.target.thumbnailUrl]);
  }
  return map;
}
