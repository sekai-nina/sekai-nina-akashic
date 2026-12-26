import { notFound } from "next/navigation";
import { unstable_cache } from "next/cache";
import { Prisma, type ClearanceLevel, type RelationType } from "@prisma/client";
import { prismaInternal } from "@/lib/db";
import { accessibleClassifications, classificationFilterSql } from "@/lib/classification";
import { CACHE_TAGS } from "@/lib/cache";
import { auth } from "@/lib/auth";
import { FullGraph } from "./full-graph";

const NINA_ENTITY_ID = "cmmtp8vrg0004mo381neyztvn";

/**
 * RLS をバイパスし、アセットの区分で明示的に絞る。RLS 越し (withClearance) だと新奈の紐づき 8,000 行と
 * そのリレーションの 1 行ずつに RLS がかかり、キャッシュが切れたときに本番で 7 秒以上かかっていた (2026-12-26)。
 * 絞り方は RLS と同じ: AssetEntity は親 Asset の区分、AssetRelation は両端の Asset の区分 (≦ クリアランス)
 */
async function getFullGraphData(clearance: string) {
  const levels = accessibleClassifications(clearance as ClearanceLevel);
  if (levels.length === 0) return { nodes: [], edges: [] };
  const visible = { classification: { in: levels } };
  const db = prismaInternal;

  // 片方が新奈のアセットのリレーション (両端とも見えるものだけ)。新奈の紐づき 8,000 件の ID を引いてから
  // `IN (…)` で渡すと 1.2〜1.7 秒かかるので、1 本の SQL で EXISTS にする (0.3 秒)
  const relations = await db.$queryRaw<{ sourceId: string; targetId: string; relationType: RelationType }[]>(Prisma.sql`
    SELECT r."sourceId", r."targetId", r."relationType"
    FROM "AssetRelation" r
    JOIN "Asset" s ON s.id = r."sourceId"
    JOIN "Asset" t ON t.id = r."targetId"
    WHERE ${classificationFilterSql(clearance, "s")} AND ${classificationFilterSql(clearance, "t")}
      AND (EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."entityId" = ${NINA_ENTITY_ID} AND ae."assetId" = r."sourceId")
        OR EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."entityId" = ${NINA_ENTITY_ID} AND ae."assetId" = r."targetId"))`);
  if (relations.length === 0) return { nodes: [], edges: [] };

  const ids = [...new Set(relations.flatMap((r) => [r.sourceId, r.targetId]))];
  // リレーション数は `_count` で数えない (AssetRelation 全体を数えてから JOIN する SQL になる)。ID で絞った groupBy にする
  const [assets, bySource, byTarget] = await Promise.all([
    db.asset.findMany({
      where: { id: { in: ids }, ...visible },
      select: { id: true, title: true, kind: true, thumbnailUrl: true },
    }),
    db.assetRelation.groupBy({
      by: ["sourceId"],
      where: { sourceId: { in: ids }, source: visible, target: visible },
      _count: { _all: true },
    }),
    db.assetRelation.groupBy({
      by: ["targetId"],
      where: { targetId: { in: ids }, source: visible, target: visible },
      _count: { _all: true },
    }),
  ]);
  const relationCounts = new Map<string, number>();
  for (const r of bySource) relationCounts.set(r.sourceId, (relationCounts.get(r.sourceId) ?? 0) + r._count._all);
  for (const r of byTarget) relationCounts.set(r.targetId, (relationCounts.get(r.targetId) ?? 0) + r._count._all);

  const nodes = assets.map((a) => ({
    id: a.id,
    label: a.title || "(無題)",
    kind: a.kind,
    thumbnailUrl: a.thumbnailUrl,
    relationCount: relationCounts.get(a.id) ?? 0,
  }));
  // relations は両端とも見えるものだけなので、そのまま辺にする
  const edges = relations.map((r) => ({ from: r.sourceId, to: r.targetId, relationType: r.relationType }));

  return { nodes, edges };
}

// 新奈の全アセット → リレーション → 両端のアセットと 3 段引くので毎回は重い。
// 題とサムネイルを載せるので、アセットの区分を上げたあと下のクリアランスに見え続ける時間を
// 短く抑える (API からの区分変更は assets タグを飛ばさない)。60 秒は他の一覧キャッシュと同じ
const getCachedFullGraphData = (clearance: string) =>
  unstable_cache(() => getFullGraphData(clearance), [`full-graph-${clearance}`], {
    tags: [CACHE_TAGS.assets],
    revalidate: 60,
  })();

export default async function GraphPage() {
  const session = await auth();
  // middleware がログインへ飛ばすが、レンダリングはそれと競合して走る。
  // ガードしないと未認証リクエストのたびにサーバー側で例外になる
  if (!session?.user) notFound();
  const userClearance = session.user.clearance;
  const { nodes, edges } = await getCachedFullGraphData(userClearance);

  return (
    <div className="max-w-6xl mx-auto py-6 space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">グラフビュー</h1>
        <p className="text-sm text-slate-500 mt-1">
          {nodes.length} アセット / {edges.length} リレーション
        </p>
      </div>
      <FullGraph nodes={nodes} edges={edges} />
    </div>
  );
}
