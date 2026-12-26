import { notFound } from "next/navigation";
import { unstable_cache } from "next/cache";
import { withClearance } from "@/lib/db";
import { CACHE_TAGS } from "@/lib/cache";
import { auth } from "@/lib/auth";
import { FullGraph } from "./full-graph";

const NINA_ENTITY_ID = "cmmtp8vrg0004mo381neyztvn";

async function getFullGraphData(clearance: string) {
  return withClearance(clearance, async (tx) => {
    // Get asset IDs linked to Nina (filtered by RLS)
    const ninaAssets = await tx.assetEntity.findMany({
      where: { entityId: NINA_ENTITY_ID },
      select: { assetId: true },
    });
    const ninaAssetIds = new Set(ninaAssets.map((a) => a.assetId));

    if (ninaAssetIds.size === 0) return { nodes: [], edges: [] };

    // Get relations where at least one side is a Nina asset
    const relations = await tx.assetRelation.findMany({
      where: {
        OR: [
          { sourceId: { in: [...ninaAssetIds] } },
          { targetId: { in: [...ninaAssetIds] } },
        ],
      },
      select: {
        sourceId: true,
        targetId: true,
        relationType: true,
      },
    });

    if (relations.length === 0) return { nodes: [], edges: [] };

    // Collect all unique asset IDs (including non-Nina neighbors)
    const assetIds = new Set<string>();
    for (const r of relations) {
      assetIds.add(r.sourceId);
      assetIds.add(r.targetId);
    }

    // リレーション数は `_count: { relationsAsSource, relationsAsTarget }` で数えない。AssetRelation 全体を
    // RLS 越しに数えてから JOIN する SQL になり、本番で 4〜10 秒かかっていた (2026-12-26)。
    // 対象のアセットに絞った groupBy なら RLS は絞った行にしか当たらない (同じトランザクションなので見える分だけ数える)
    const ids = [...assetIds];
    const [assets, bySource, byTarget] = await Promise.all([
      tx.asset.findMany({
        where: { id: { in: ids } },
        select: { id: true, title: true, kind: true, thumbnailUrl: true },
      }),
      tx.assetRelation.groupBy({ by: ["sourceId"], where: { sourceId: { in: ids } }, _count: { _all: true } }),
      tx.assetRelation.groupBy({ by: ["targetId"], where: { targetId: { in: ids } }, _count: { _all: true } }),
    ]);
    const relationCounts = new Map<string, number>();
    for (const r of bySource) relationCounts.set(r.sourceId, (relationCounts.get(r.sourceId) ?? 0) + r._count._all);
    for (const r of byTarget) relationCounts.set(r.targetId, (relationCounts.get(r.targetId) ?? 0) + r._count._all);

    // Only include edges where both ends are visible
    const visibleIds = new Set(assets.map((a) => a.id));

    const nodes = assets.map((a) => ({
      id: a.id,
      label: a.title || "(無題)",
      kind: a.kind,
      thumbnailUrl: a.thumbnailUrl,
      relationCount: relationCounts.get(a.id) ?? 0,
    }));

    const edges = relations
      .filter((r) => visibleIds.has(r.sourceId) && visibleIds.has(r.targetId))
      .map((r) => ({
        from: r.sourceId,
        to: r.targetId,
        relationType: r.relationType,
      }));

    return { nodes, edges };
  });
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
