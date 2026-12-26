import {
  AssetKind,
  AssetStatus,
  TrustLevel,
  SourceType,
  StorageProvider,
  TextType,
  EntityType,
  SourceKind,
  ClearanceLevel,
} from "@prisma/client";
import { prismaInternal, withClearance } from "@/lib/db";
import { normalizeText } from "@/lib/utils";
import { logAudit } from "./audit";
import { backupAssetToDrive } from "@/lib/drive";
import { assertClearance } from "@/lib/classification";
import { entityClearanceWhere } from "./entities";
import { clearNinaAbsentIfLinking } from "./nina-appearance";
import { groupRoleLabelUpdates } from "@/lib/role-label";

export interface CreateAssetData {
  kind: AssetKind;
  classification: ClearanceLevel;
  title?: string;
  description?: string;
  status?: AssetStatus;
  trustLevel?: TrustLevel;
  canonicalDate?: Date | null;
  originalFilename?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  sha256?: string | null;
  sourceType?: SourceType;
  storageProvider?: StorageProvider;
  storageKey?: string | null;
  storageUrl?: string | null;
  thumbnailUrl?: string | null;
  messageBodyPreview?: string | null;
  discordGuildId?: string | null;
  discordChannelId?: string | null;
  discordMessageId?: string | null;
  discordMessageUrl?: string | null;
  discordAuthorId?: string | null;
  discordAuthorName?: string | null;
  discordPostedAt?: Date | null;
  texts?: Array<{
    textType: TextType;
    content: string;
    language?: string;
  }>;
  entities?: Array<{
    entityId: string;
    roleLabel?: string;
  }>;
  sourceRecords?: Array<{
    sourceKind: SourceKind;
    title?: string;
    url?: string | null;
    publisher?: string | null;
    publishedAt?: Date | null;
    metadata?: Record<string, unknown>;
  }>;
}

export interface UpdateAssetData {
  kind?: AssetKind;
  classification?: ClearanceLevel;
  title?: string;
  description?: string;
  status?: AssetStatus;
  trustLevel?: TrustLevel;
  canonicalDate?: Date | null;
  originalFilename?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  sha256?: string | null;
  sourceType?: SourceType;
  storageProvider?: StorageProvider;
  storageKey?: string | null;
  storageUrl?: string | null;
  thumbnailUrl?: string | null;
  messageBodyPreview?: string | null;
  discordGuildId?: string | null;
  discordChannelId?: string | null;
  discordMessageId?: string | null;
  discordMessageUrl?: string | null;
  discordAuthorId?: string | null;
  discordAuthorName?: string | null;
  discordPostedAt?: Date | null;
  // 指定時はアセットの texts を全置換する（ライブのセトリ修正など）
  texts?: Array<{
    textType: TextType;
    content: string;
    language?: string;
  }>;
  // 指定した textType のみを非破壊で追加/更新する（body 等の既存 text を消さない）。
  // 今日の発見の extracted(引用)/annotation(見出し) 保存などに使う。texts と併用不可。
  upsertTexts?: Array<{
    textType: TextType;
    content: string;
    language?: string;
  }>;
  entities?: Array<{
    entityId: string;
    roleLabel?: string;
  }>;
  sourceRecords?: Array<{
    sourceKind: SourceKind;
    title?: string;
    url?: string | null;
    publisher?: string | null;
    publishedAt?: Date | null;
    metadata?: Record<string, unknown>;
  }>;
}

export interface ListAssetsFilters {
  status?: AssetStatus;
  kind?: AssetKind;
  trustLevel?: TrustLevel;
  sourceType?: SourceType;
  updatedSince?: Date;
  entityId?: string; // 指定エンティティ(タグ/人物等)が紐づくアセットのみに絞る
  page?: number;
  perPage?: number;
  include?: string[];
}

export async function createAsset(data: CreateAssetData, userId: string | null, clearance: string) {
  const { texts, entities, sourceRecords, ...assetFields } = data;

  // Check user can set this classification level
  assertClearance(clearance, data.classification);

  const asset = await withClearance(clearance, async (tx) => {
    const created = await tx.asset.create({
      data: {
        ...assetFields,
        createdById: userId ?? null,
        updatedById: userId ?? null,
        texts: texts
          ? {
              create: texts.map((t) => ({
                textType: t.textType,
                content: t.content,
                normalizedContent: normalizeText(t.content),
                language: t.language,
                createdById: userId ?? null,
              })),
            }
          : undefined,
        entities: entities
          ? {
              create: entities.map((e) => ({
                entityId: e.entityId,
                roleLabel: e.roleLabel,
              })),
            }
          : undefined,
        sourceRecords: sourceRecords
          ? {
              create: sourceRecords.map((s) => ({
                sourceKind: s.sourceKind,
                title: s.title ?? "",
                url: s.url,
                publisher: s.publisher,
                publishedAt: s.publishedAt,
                metadata: (s.metadata ?? {}) as object,
              })),
            }
          : undefined,
      },
      include: {
        texts: true,
        entities: {
          where: { entity: entityClearanceWhere(clearance) },
          include: { entity: true },
        },
        sourceRecords: true,
        annotations: true,
        dossierItems: true,
      },
    });
    return created;
  });

  await logAudit({
    actorId: userId,
    action: "asset.create",
    targetType: "Asset",
    targetId: asset.id,
    metadata: { kind: asset.kind, title: asset.title },
  });

  // Driveにバックアップ（非同期・ノンブロッキング）
  backupAssetToDrive(asset.id).catch((err) =>
    console.error("Asset backup to Drive failed:", err)
  );

  return asset;
}

export async function updateAsset(
  id: string,
  data: UpdateAssetData,
  userId: string | null,
  clearance: string
) {
  const { texts, upsertTexts, entities, sourceRecords, ...assetFields } = data;

  // If changing classification, check user can set the new level
  if (data.classification) {
    assertClearance(clearance, data.classification);
  }

  const asset = await withClearance(clearance, async (tx) => {
    // トップレベルフィールドの更新
    const updated = await tx.asset.update({
      where: { id },
      data: {
        ...assetFields,
        updatedById: userId ?? null,
      },
    });

    // texts: 指定時は全置換（既存を削除して作り直す）
    if (texts) {
      await tx.assetText.deleteMany({ where: { assetId: id } });
      if (texts.length > 0) {
        await tx.assetText.createMany({
          data: texts.map((t) => ({
            assetId: id,
            textType: t.textType,
            content: t.content,
            normalizedContent: normalizeText(t.content),
            language: t.language,
            createdById: userId ?? null,
          })),
        });
      }
    }

    // upsertTexts: 指定した textType のみ非破壊で追加/更新（body 等は残す）
    if (upsertTexts && upsertTexts.length > 0) {
      const types = [...new Set(upsertTexts.map((t) => t.textType))];
      await tx.assetText.deleteMany({
        where: { assetId: id, textType: { in: types } },
      });
      await tx.assetText.createMany({
        data: upsertTexts.map((t) => ({
          assetId: id,
          textType: t.textType,
          content: t.content,
          normalizedContent: normalizeText(t.content),
          language: t.language,
          createdById: userId ?? null,
        })),
      });
    }

    // entities: upsert（既存は roleLabel を渡されたときだけ更新、新規は追加）
    // 1 件ずつ upsert するとトランザクション内で N 往復になるので、
    // 既存を 1 回引いてから「更新分」と「新規分」に分けて撃つ (最大 3 往復)
    if (entities && entities.length > 0) {
      const entityIds = entities.map((e) => e.entityId);
      // 坂井新奈を付けるなら「出ていない」を外す (両立させない。#261)
      await clearNinaAbsentIfLinking(tx, id, entityIds);
      const existing = await tx.assetEntity.findMany({
        where: { assetId: id, entityId: { in: entityIds } },
        select: { entityId: true },
      });
      const existingIds = new Set(existing.map((x) => x.entityId));

      const toCreate = entities.filter((e) => !existingIds.has(e.entityId));
      if (toCreate.length > 0) {
        await tx.assetEntity.createMany({
          data: toCreate.map((e) => ({
            assetId: id,
            entityId: e.entityId,
            roleLabel: e.roleLabel ?? null,
          })),
          skipDuplicates: true,
        });
      }

      // roleLabel の更新が要るものだけ。値ごとにまとめて updateMany で撃つ。
      // roleLabel を渡されなかった既存の紐づきは触らない (MCP の update_asset 等が
      // entityId だけで呼ぶと、本人の author が null に上書きされていた。#392)
      const byRole = groupRoleLabelUpdates(entities, existingIds);
      for (const [roleLabel, ids] of byRole) {
        await tx.assetEntity.updateMany({
          where: { assetId: id, entityId: { in: ids } },
          data: { roleLabel },
        });
      }
    }

    // sourceRecords: 追加方式
    if (sourceRecords && sourceRecords.length > 0) {
      await tx.sourceRecord.createMany({
        data: sourceRecords.map((s) => ({
          assetId: id,
          sourceKind: s.sourceKind,
          title: s.title ?? "",
          url: s.url,
          publisher: s.publisher,
          publishedAt: s.publishedAt,
          metadata: (s.metadata ?? {}) as object,
        })),
      });
    }

    // リレーション込みで返す
    return tx.asset.findUniqueOrThrow({
      where: { id },
      include: {
        texts: true,
        entities: {
          where: { entity: entityClearanceWhere(clearance) },
          include: { entity: true },
        },
        sourceRecords: true,
        annotations: true,
        dossierItems: true,
      },
    });
  });

  await logAudit({
    actorId: userId,
    action: "asset.update",
    targetType: "Asset",
    targetId: id,
    metadata: {
      updatedFields: Object.keys(data),
      entitiesAdded: entities?.length ?? 0,
      sourceRecordsAdded: sourceRecords?.length ?? 0,
    },
  });

  // Driveバックアップを更新（非同期・ノンブロッキング）
  backupAssetToDrive(id).catch((err) =>
    console.error("Asset backup to Drive failed:", err)
  );

  return asset;
}

export async function getAsset(id: string, clearance: string) {
  return withClearance(clearance, async (tx) => {
    return tx.asset.findUnique({
      where: { id },
      include: {
        texts: true,
        entities: {
          where: { entity: entityClearanceWhere(clearance) },
          include: { entity: true },
        },
        sourceRecords: true,
        annotations: true,
        dossierItems: true,
      },
    });
  });
}

/** `getAssetSummaries` で 1 回に引ける ID の数 */
export const ASSET_BATCH_MAX_IDS = 500;

/**
 * ID をまとめて、出典の表示に要る列だけ引く (POST /api/v1/assets/batch)。
 * サイトの組み立て (sekai-nina-site の sync-sources) が記事の出典 約 370 件を `/assets/:id` で 1 件ずつ、
 * 本文 (texts) ごと取っていて、push のたびに 25 秒ほど秒 25 本の問い合わせが DB を混ませていた (2026-12-26)。
 * 見えない ID・無い ID は返さない (`/assets/:id` の 404 と同じ)。sourceRecords は `getAsset` と同じく並びを指定しない
 */
export async function getAssetSummaries(ids: string[], clearance: string) {
  return withClearance(clearance, (tx) =>
    tx.asset.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        title: true,
        kind: true,
        sourceType: true,
        canonicalDate: true,
        storageUrl: true,
        classification: true,
        updatedAt: true,
        sourceRecords: { select: { url: true, publisher: true } },
      },
    })
  );
}

/**
 * 存在確認と classification だけを引く軽量版。
 *
 * getAsset は texts / entities / sourceRecords / annotations / dossierItems を
 * 全部 include するので、更新前の存在チェックに使うと本文を 2 回転送することになる。
 */
export async function getAssetClassification(id: string, clearance: string) {
  return withClearance(clearance, (tx) =>
    tx.asset.findUnique({ where: { id }, select: { id: true, classification: true } })
  );
}

export async function listAssets(filters: ListAssetsFilters = {}, clearance: string) {
  const { status, kind, trustLevel, sourceType, updatedSince, entityId, page = 1, perPage = 20, include } = filters;

  return withClearance(clearance, async (tx) => {
    const where = {
      ...(status ? { status } : {}),
      ...(kind ? { kind } : {}),
      ...(trustLevel ? { trustLevel } : {}),
      ...(sourceType ? { sourceType } : {}),
      ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
      ...(entityId ? { entities: { some: { entityId } } } : {}),
    };

    const skip = (page - 1) * perPage;

    const includeRelations = include?.length
      ? {
          ...(include.includes("sourceRecords") ? { sourceRecords: true } : {}),
          ...(include.includes("texts") ? { texts: true } : {}),
          ...(include.includes("entities")
            ? {
                entities: {
                  where: { entity: entityClearanceWhere(clearance) },
                  include: { entity: true },
                },
              }
            : {}),
        }
      : undefined;

    const items = await tx.asset.findMany({
      where,
      skip,
      take: perPage,
      orderBy: { createdAt: "desc" },
      ...(includeRelations ? { include: includeRelations } : {}),
    });
    const total = await tx.asset.count({ where });

    return { items, total };
  });
}

export async function deleteAsset(id: string, userId: string | null, clearance: string) {
  const asset = await withClearance(clearance, async (tx) => {
    const found = await tx.asset.findUnique({ where: { id } });
    if (!found) throw new Error("Asset not found");
    await tx.asset.delete({ where: { id } });
    return found;
  });
  await logAudit({
    actorId: userId,
    action: "asset.delete",
    targetType: "Asset",
    targetId: id,
    metadata: { title: asset.title },
  });
}

export async function checkDuplicateHash(sha256: string) {
  return prismaInternal.asset.findMany({
    where: { sha256 },
  });
}
