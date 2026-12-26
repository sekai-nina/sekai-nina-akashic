import { EntityType, Prisma, type ClearanceLevel } from "@prisma/client";
import { prisma, prismaInternal, withClearance } from "@/lib/db";
import { accessibleClassifications, classificationFilterSql } from "@/lib/classification";
import { normalizeText, spacelessKey } from "@/lib/utils";
import { logAudit } from "./audit";
import { clearNinaAbsentIfLinking } from "./nina-appearance";
import { roleLabelUpdate } from "@/lib/role-label";

/**
 * クリアランスで参照できない place エンティティを除くための WHERE 断片。
 *
 * Entity テーブルには実質的な RLS が無い (`entity_app_runtime` は `qual: true` の
 * 素通しポリシーで、アクセス許可のためだけに存在する)。そのため `type: "place"` の
 * エンティティは、紐づく Place が上位機密でも名前と説明が誰にでも列挙できてしまう。
 * Place 側の RLS は Place 行そのものしか守らない。
 *
 * Entity は CLI のバックアップを含む複数箇所から素の `prisma` で触られており、
 * DB 側に本物のポリシーを足すと `app.clearance` 未設定の経路が無言で 0 行になる
 * (バックアップから聖地が欠落する) ため、アプリ層で塞ぐ。
 *
 * **必ず `withClearance` の中で使うこと。** 素の `prisma` から使うと Place の RLS で
 * 全 Place が見えず、place エンティティが丸ごと消える (安全側だが実用にならない)。
 *
 * Place を持たない place エンティティ (孤児) も除外される。RLS で隠れている Place と
 * 「Place が無い」は Prisma からは区別できないため、孤児を通すと機密の聖地まで通ってしまう。
 * 孤児が生まれないよう findOrCreateEntity 側で `type: "place"` を拒否している。
 */
export function entityClearanceWhere(clearance: string): Prisma.EntityWhereInput {
  const allowed = accessibleClassifications(clearance as ClearanceLevel);
  return {
    OR: [
      { type: { not: "place" } },
      { place: { classification: { in: allowed.length > 0 ? allowed : ["public"] } } },
    ],
  };
}

/**
 * 汎用のエンティティ作成。**`type: "place"` は受け付けない。**
 *
 * 聖地は Entity と Place が 1:1 で対になっている前提で、Place を持たない place
 * エンティティ (孤児) ができると entityClearanceWhere から恒久的に消えてしまう
 * (RLS で隠れている Place と「Place が無い」を区別できないため)。
 * 聖地の作成は createPlace を通すこと。
 */
export async function findOrCreateEntity(type: EntityType, canonicalName: string) {
  if (type === "place") {
    throw new Error(
      "place エンティティは createPlace 経由で作成してください (Place と対で作る必要があります)"
    );
  }
  const normalizedName = normalizeText(canonicalName);

  // 空白だけが違う既存のエンティティに寄せる。canonicalName の完全一致だけだと、
  // 2026-09-30 に外部クライアントが「上村 ひなの」形式で送ってきた 26 人分が別のエンティティになった。
  // Entity は 500 行ほどなので、同じ type を全部引いて比べる
  const key = spacelessKey(canonicalName);
  // 古いものを優先する (空白違いが複数残っていても毎回同じものに寄る)
  const sameType = await prisma.entity.findMany({ where: { type }, orderBy: { createdAt: "asc" } });
  const existing =
    sameType.find((e) => e.canonicalName === canonicalName) ?? sameType.find((e) => spacelessKey(e.canonicalName) === key);
  if (existing) return existing;

  return prisma.entity.upsert({
    where: {
      type_canonicalName: { type, canonicalName },
    },
    update: {},
    create: {
      type,
      canonicalName,
      normalizedName,
    },
  });
}

export async function searchEntities(
  query: string,
  type?: EntityType,
  take: number = 20,
  clearance: string = "public"
) {
  const normalizedQuery = normalizeText(query);

  // Place の RLS を効かせるため withClearance の中で引く (素の prisma だと
  // entityClearanceWhere が place エンティティを全部落としてしまう)
  return withClearance(clearance, (tx) =>
    tx.entity.findMany({
      where: {
        AND: [
          entityClearanceWhere(clearance),
          {
            ...(type ? { type } : {}),
            normalizedName: {
              contains: normalizedQuery,
              mode: "insensitive",
            },
          },
        ],
      },
      take,
      orderBy: { canonicalName: "asc" },
    })
  );
}

export async function listEntities(
  type?: EntityType,
  page: number = 1,
  perPage: number = 20,
  clearance: string = "public"
) {
  const where: Prisma.EntityWhereInput = {
    AND: [entityClearanceWhere(clearance), type ? { type } : {}],
  };
  const skip = (page - 1) * perPage;

  return withClearance(clearance, async (tx) => {
    const items = await tx.entity.findMany({
      where,
      skip,
      take: perPage,
      orderBy: { canonicalName: "asc" },
    });
    const total = await tx.entity.count({ where });
    return { items, total };
  });
}

/** ID 引き。クリアランスで参照できない place エンティティは null を返す。 */
export async function getEntityById(id: string, clearance: string) {
  // 紐づきアセット数は RLS 越しに数えない。`_count: { assets }` は AssetEntity の 1 行ずつに RLS (親 Asset の区分) を
  // 当てるので、坂井新奈 (8,000 行超) だと 15 秒の上限を超えて /api/v1/entities/:id が 500 になっていた (2026-12)。
  // RLS をバイパスし、区分で明示的に絞ってこの 1 件だけ数える (`getCachedEntityAssetCounts` と同じ数え方)
  const [entity, count] = await Promise.all([
    withClearance(clearance, (tx) => tx.entity.findFirst({ where: { AND: [{ id }, entityClearanceWhere(clearance)] } })),
    countEntityAssets(id, clearance),
  ]);
  // 見えないエンティティ (上位機密の聖地) は件数も返さない
  return entity ? { ...entity, _count: { assets: count } } : null;
}

/**
 * 1 つのエンティティに紐づくアセットのうち、そのクリアランスで見える分の件数。
 *
 * Prisma の `_count: { assets }` は AssetEntity 全体 (44 万行) を entityId ごとに数えてから JOIN する SQL になり、
 * 1 行ずつ RLS がかかって秒単位で遅い。RLS をバイパスして親 Asset の区分で明示的に絞る。
 * AssetEntity の RLS は「親 Asset の区分 ≦ クリアランス」だけなので、件数は RLS 越しに数えたのと同じになる。
 * **エンティティ自体が見えるか (上位機密の聖地) は呼び出し側で確かめる。** 見えないエンティティの件数を返さないこと
 */
export async function countEntityAssets(entityId: string, clearance: string): Promise<number> {
  if (accessibleClassifications(clearance as ClearanceLevel).length === 0) return 0;
  const rows = await prismaInternal.$queryRaw<{ n: bigint }[]>(Prisma.sql`
    SELECT count(*) AS n
    FROM "AssetEntity" ae JOIN "Asset" a ON a.id = ae."assetId"
    WHERE ae."entityId" = ${entityId} AND ${classificationFilterSql(clearance)}`);
  return Number(rows[0]?.n ?? 0);
}

/**
 * 種類 (place / event など) ごとに、エンティティに紐づく見える分のアセット数。`{ [entityId]: 件数 }` (0 件のエンティティは載らない)。
 * 数え方・注意は `countEntityAssets` と同じ。全エンティティを数える `getCachedEntityAssetCounts` (本番で 6〜10 秒) と違い、
 * その種類の行だけを索引で引くので、聖地 65 件・イベント 45 件で 0.05〜0.6 秒
 */
export async function countAssetsByEntityType(type: EntityType, clearance: string): Promise<Record<string, number>> {
  if (accessibleClassifications(clearance as ClearanceLevel).length === 0) return {};
  // ID を先に引いて値の並びで渡す。`IN (SELECT id FROM "Entity" WHERE type = …)` と書くと、プランナが件数を
  // 見誤って AssetEntity と Asset を全件読む hash join にし、本番で 0.85〜5.5 秒かかった (値の並びなら 0.05 秒)
  const ids = (await prismaInternal.entity.findMany({ where: { type }, select: { id: true } })).map((e) => e.id);
  if (ids.length === 0) return {};
  const rows = await prismaInternal.$queryRaw<{ entityId: string; n: bigint }[]>(Prisma.sql`
    SELECT ae."entityId", count(*) AS n
    FROM "AssetEntity" ae JOIN "Asset" a ON a.id = ae."assetId"
    WHERE ae."entityId" IN (${Prisma.join(ids)})
      AND ${classificationFilterSql(clearance)}
    GROUP BY ae."entityId"`);
  return Object.fromEntries(rows.map((r) => [r.entityId, Number(r.n)]));
}

export async function addEntityToAsset(
  assetId: string,
  entityId: string,
  clearance: string,
  roleLabel?: string
) {
  const assetEntity = await withClearance(clearance, async (tx) => {
    // 坂井新奈を付けたら「出ていない」を外す (#261)
    await clearNinaAbsentIfLinking(tx, assetId, [entityId]);
    return tx.assetEntity.upsert({
      where: {
        assetId_entityId: { assetId, entityId },
      },
      // 渡されなければ既存の roleLabel (本人の author 等) を残す (#392)
      update: roleLabelUpdate(roleLabel),
      create: {
        assetId,
        entityId,
        roleLabel: roleLabel ?? null,
      },
    });
  });

  await logAudit({
    action: "entity.addToAsset",
    targetType: "AssetEntity",
    targetId: assetEntity.id,
    metadata: { assetId, entityId, roleLabel },
  });

  return assetEntity;
}

export async function removeEntityFromAsset(assetId: string, entityId: string, clearance: string) {
  return withClearance(clearance, async (tx) => {
    return tx.assetEntity.delete({
      where: {
        assetId_entityId: { assetId, entityId },
      },
    });
  });
}
