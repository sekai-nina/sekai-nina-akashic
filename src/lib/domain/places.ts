import { ClearanceLevel, Prisma, type PlaceKind } from "@prisma/client";
import { prismaInternal, withClearance } from "@/lib/db";
import { accessibleClassifications, classificationFilterSql } from "@/lib/classification";
import { isPublishablePlace } from "@/lib/articles/frontmatter";
import { normalizeText } from "@/lib/utils";
import { withAssetCount } from "@/lib/cache";
import type { AreaHint } from "@/lib/places/area-hints";
import { dropExtraLocation, hasInlineLocation, redactBody, syncCards, type PlaceIdentity } from "@/lib/articles/place-redact";
import { logAudit } from "./audit";
import { countAssetsByEntityType, countEntityAssets } from "./entities";
import { articlesCarrying, findCarryingArticleIds, takeDownPlace, type TakedownResult } from "./place-takedown";

export interface CreatePlaceData {
  canonicalName: string;
  latitude: number;
  longitude: number;
  googleMapsUrl?: string;
  address?: string;
  description?: string;
  aliases?: string[];
  kind?: PlaceKind | null;
  area?: string | null;
  classification?: ClearanceLevel;
}

export interface UpdatePlaceData {
  canonicalName?: string;
  latitude?: number;
  longitude?: number;
  googleMapsUrl?: string | null;
  address?: string | null;
  description?: string;
  kind?: PlaceKind | null; // null で未設定に戻す。undefined は変更なし
  area?: string | null; // 同上
  classification?: ClearanceLevel;
}

// エリア名は前後の空白を落とし、空なら未設定 (null) にする
export function normalizeArea(area: string | null | undefined): string | null | undefined {
  if (area === undefined) return undefined;
  const t = (area ?? "").trim();
  return t ? t : null;
}

/**
 * 聖地が記事の push 出力 (`locations` の name / 有無) を変えたときに、紐づく記事を push 待ちにする (#283)。
 * `editedAt` も立てる: 立てないと push 前の再取り込みが「ファイルと値が違う」を取りこぼし扱いにして
 * dirty を落とす (取り込みの preserved ガードは editedAt を見る)
 */
export async function markArticlesForPlace(tx: Prisma.TransactionClient, placeId: string) {
  await tx.article.updateMany({ where: articlesOfPlace(placeId), data: { dirty: true, editedAt: new Date() } });
  await markWrittenArticles(tx, placeId);
}

/**
 * 聖地とつながっていなくても、同じ場所が直書き・本文のカードで入っている記事を push 待ちにする
 * (公開の聖地に登録すると出るようになり、限定にすると出なくなる)。記事の中身は変えていないので、開いている編集画面を
 * 「ほかで変わった」にしないよう `updatedAt` は動かさない
 */
async function markWrittenArticles(tx: Prisma.TransactionClient, placeId: string) {
  const row = await tx.place.findUnique({ where: { id: placeId }, include: { entity: true } });
  if (!row) return;
  const place = identityOf(row);
  const articles = await tx.article.findMany({ where: { AND: [articlesCarrying(place), { dirty: false }] }, select: { id: true, body: true, frontmatterExtra: true } });
  const ids = articles.filter((a) => hasInlineLocation(a.frontmatterExtra, place) || redactBody(a.body, [place]) !== a.body).map((a) => a.id);
  if (ids.length) await tx.$executeRaw`UPDATE "Article" SET dirty = true, "editedAt" = now() WHERE id IN (${Prisma.join(ids)})`;
}

/** 聖地が載っている記事 */
export function articlesOfPlace(placeId: string): Prisma.ArticleWhereInput {
  return {
    OR: [
      { places: { some: { placeId } } },
      // backfill 前・backfill が移せなかった記事は frontmatterExtra.locations に place_id が残っている
      { frontmatterExtra: { path: ["locations"], array_contains: [{ place_id: placeId }] } },
    ],
  };
}

type PlaceRow = Prisma.PlaceGetPayload<{ include: { entity: true } }>;

const identityOf = (p: PlaceRow): PlaceIdentity & { address: string | null } => ({
  id: p.id,
  name: p.entity.canonicalName,
  googleMapsUrl: p.googleMapsUrl,
  latitude: p.latitude,
  longitude: p.longitude,
  address: p.address,
});

/**
 * 聖地の名前・URL・位置が変わった (`after`)・聖地を消す (`after` が null) とき、記事に書かれた写しを合わせる。
 * 写しは本文の地図のカードと、`frontmatterExtra.locations` の ID なしの直書き。放っておくと、前の値がサイトに
 * 残り続けるうえ、新しい値では突き合わせられなくなって、あとで限定にしても消せない。地の文には触らない
 */
async function rewritePlaceCopies(tx: Prisma.TransactionClient, before: PlaceRow, after: PlaceRow | null) {
  const from = identityOf(before);
  const articles = await tx.article.findMany({
    where: articlesCarrying(from),
    select: { id: true, body: true, frontmatterExtra: true, places: { where: { placeId: before.id }, select: { id: true } } },
  });
  for (const a of articles) {
    const body = after ? syncCards(a.body, from, identityOf(after)) : redactBody(a.body, [from]);
    // 聖地とつながっている記事だけ、直書きを外す (つながりの方が書き出される)
    const extra = !after || a.places.length ? dropExtraLocation(a.frontmatterExtra, from) : null;
    if (body === a.body && !extra) continue;
    await tx.article.update({
      where: { id: a.id },
      data: { body, ...(extra ? { frontmatterExtra: extra as Prisma.InputJsonObject } : {}), dirty: true, editedAt: new Date() },
    });
  }
}

export type PlaceWithEntity = Awaited<ReturnType<typeof getPlaceById>> & {};

/** 聖地 (Entity と Place の対) を作る。ほかの変更と同じトランザクションで作るとき用 (監査ログは呼び出し側) */
export async function insertPlace(tx: Prisma.TransactionClient, data: CreatePlaceData) {
  const entity = await tx.entity.upsert({
    where: {
      type_canonicalName: { type: "place", canonicalName: data.canonicalName },
    },
    update: {
      description: data.description ?? undefined,
      aliases: data.aliases ? JSON.stringify(data.aliases) : undefined,
    },
    create: {
      type: "place",
      canonicalName: data.canonicalName,
      normalizedName: normalizeText(data.canonicalName),
      description: data.description ?? "",
      aliases: JSON.stringify(data.aliases ?? []),
    },
  });

  const place = await tx.place.create({
    data: {
      entityId: entity.id,
      latitude: data.latitude,
      longitude: data.longitude,
      googleMapsUrl: data.googleMapsUrl ?? null,
      address: data.address ?? null,
      kind: data.kind ?? null,
      area: normalizeArea(data.area) ?? null,
      classification: data.classification ?? "internal",
    },
    include: { entity: true },
  });
  // 候補のまま記事に入っていた場所は、登録すると次の push で出る
  if (isPublishablePlace(place)) await markWrittenArticles(tx, place.id);
  return place;
}

export async function createPlace(data: CreatePlaceData, clearance: string) {
  const place = await withClearance(clearance, (tx) => insertPlace(tx, data));

  await logAudit({
    action: "place.create",
    targetType: "Place",
    targetId: place.id,
    metadata: { canonicalName: data.canonicalName },
  });
  // 公開中の記事に、座標の直書きやカードでもう載っていることがある
  if (!isPublishablePlace(place)) await takeDownPlace(identityOf(place));

  // 既存のエンティティを upsert で拾ったときはアセットが紐づいていることがある
  return withEntityAssetCount(place, await countEntityAssets(place.entityId, clearance));
}

/**
 * 聖地のエンティティに `_count.assets` (見える分の紐づきアセット数) を足す (呼び出し側・MCP の形を変えないため)。
 * Prisma の `_count: { assets }` は AssetEntity 全体を RLS 越しに数える SQL になって遅いので、`countEntityAssets` で数える。
 * 聖地が見えないとき (null) は件数を捨てる
 */
function withEntityAssetCount<P extends { entity: object }>(place: P, assets: number) {
  return { ...place, entity: { ...place.entity, _count: { assets } } };
}

/** 聖地を直す。載っている記事の push の印もここで立てる。ほかの変更と同じトランザクションで直すとき用 (監査ログは呼び出し側) */
export async function applyPlaceUpdate(tx: Prisma.TransactionClient, id: string, data: UpdatePlaceData) {
  const existing = await tx.place.findUnique({
    where: { id },
    include: { entity: true },
  });
  if (!existing) throw new Error("Place not found");

  // 記事の locations は聖地の正式名で書き出し、公開範囲 (public / internal) の聖地だけ載せる
  const renamed = !!data.canonicalName && data.canonicalName !== existing.entity.canonicalName;
  const publishabilityChanged =
    data.classification !== undefined &&
    isPublishablePlace(existing) !== isPublishablePlace({ classification: data.classification });
  if (renamed || publishabilityChanged) await markArticlesForPlace(tx, id);

  if (data.canonicalName || data.description !== undefined) {
    await tx.entity.update({
      where: { id: existing.entityId },
      data: {
        ...(data.canonicalName
          ? {
              canonicalName: data.canonicalName,
              normalizedName: normalizeText(data.canonicalName),
            }
          : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
      },
    });
  }

  const updated = await tx.place.update({
    where: { id },
    data: {
      ...(data.latitude !== undefined ? { latitude: data.latitude } : {}),
      ...(data.longitude !== undefined ? { longitude: data.longitude } : {}),
      ...(data.googleMapsUrl !== undefined ? { googleMapsUrl: data.googleMapsUrl } : {}),
      ...(data.address !== undefined ? { address: data.address } : {}),
      ...(data.kind !== undefined ? { kind: data.kind } : {}),
      ...(data.area !== undefined ? { area: normalizeArea(data.area) } : {}),
      ...(data.classification !== undefined ? { classification: data.classification } : {}),
    },
    include: { entity: true },
  });
  if (JSON.stringify(identityOf(existing)) !== JSON.stringify(identityOf(updated))) await rewritePlaceCopies(tx, existing, updated);
  return updated;
}

/**
 * 聖地を直す。**サイトに出ない公開範囲で保存したら、公開リポジトリからもその場で取り除く** (`takedown` が結果)。
 * もう限定の聖地でも、保存し直せばやり直す
 */
export async function updatePlace(id: string, data: UpdatePlaceData, clearance: string) {
  const place = await withClearance(clearance, (tx) => applyPlaceUpdate(tx, id, data));

  await logAudit({
    action: "place.update",
    targetType: "Place",
    targetId: place.id,
    metadata: data as unknown as Record<string, unknown>,
  });

  const [assets, takedown] = await Promise.all([
    countEntityAssets(place.entityId, clearance),
    data.classification !== undefined && !isPublishablePlace(place) ? takeDownPlace(identityOf(place)) : null,
  ]);
  return { ...withEntityAssetCount(place, assets), takedown };
}

/**
 * 聖地を消す (Entity ごと。素材・記事とのつながりも消える)。監査ログは呼び出し側。
 * **コミットしたあとに `takeDownRemovedPlace` を呼ぶ** (公開リポジトリから取り除く)
 */
export async function removePlace(tx: Prisma.TransactionClient, id: string) {
  const found = await tx.place.findUnique({
    where: { id },
    include: { entity: true },
  });
  if (!found) throw new Error("Place not found");

  // ArticlePlace も消えるので、locations に載っていた記事は push で消す必要がある
  if (isPublishablePlace(found)) await markArticlesForPlace(tx, id);

  const articleIds = await findCarryingArticleIds(tx, identityOf(found));
  await rewritePlaceCopies(tx, found, null);

  // Deleting the entity cascades to the place
  await tx.entity.delete({ where: { id: found.entityId } });
  return { ...found, articleIds };
}

/** 消した聖地を、公開リポジトリからも取り除く。`removed` は `removePlace` が返したもの */
export function takeDownRemovedPlace(removed: PlaceRow & { articleIds: string[] }, actorId?: string | null): Promise<TakedownResult> {
  return takeDownPlace(identityOf(removed), { articleIds: removed.articleIds, actorId });
}

export async function deletePlace(id: string, clearance: string) {
  const place = await withClearance(clearance, (tx) => removePlace(tx, id));

  await logAudit({
    action: "place.delete",
    targetType: "Place",
    targetId: id,
    metadata: { canonicalName: place.entity.canonicalName },
  });
  return takeDownRemovedPlace(place);
}

export async function listPlaces(clearance: string) {
  const clearanceOrder: ClearanceLevel[] = ["public", "internal", "confidential", "restricted"];
  const maxLevel = clearanceOrder.indexOf(clearance as ClearanceLevel);
  const allowedLevels = clearanceOrder.slice(0, maxLevel + 1);

  // アセット数は RLS 越しの _count だと遅い (API で p75 11 秒)。全エンティティを数えるキャッシュ (getCachedEntityAssetCounts) も
  // 冷えると 6〜10 秒かかり、/api/v1/places は p50 8.8 秒だった (2026-12)。聖地のエンティティだけを数える
  const [places, counts] = await Promise.all([
    withClearance(clearance, (tx) =>
      tx.place.findMany({
        where: {
          classification: { in: allowedLevels.length > 0 ? allowedLevels : ["public"] },
        },
        include: { entity: true },
        orderBy: { entity: { canonicalName: "asc" } },
      })
    ),
    countAssetsByEntityType("place", clearance),
  ]);
  return places.map((p) => ({ ...p, entity: withAssetCount(p.entity, counts) }));
}

/** エリアの入力候補用。listPlaces はエンティティとアセット数まで引いて重い (48 件で 0.7 秒) ので、座標とエリアだけ取る */
export async function listPlaceAreas(clearance: string) {
  const clearanceOrder: ClearanceLevel[] = ["public", "internal", "confidential", "restricted"];
  const maxLevel = clearanceOrder.indexOf(clearance as ClearanceLevel);
  const allowedLevels = clearanceOrder.slice(0, maxLevel + 1);

  return withClearance(clearance, (tx) =>
    tx.place.findMany({
      where: {
        classification: { in: allowedLevels.length > 0 ? allowedLevels : ["public"] },
        area: { not: null },
      },
      select: { area: true, latitude: true, longitude: true },
    })
  );
}

/**
 * 既存のエリア名と、そのエリアに属する場所の重心。
 * フォームの入力候補 (datalist) と、新規登録時の「近くの場所と同じエリア」の提案に使う。
 */
export async function listAreaHints(clearance: string): Promise<AreaHint[]> {
  const places = await listPlaceAreas(clearance);
  const acc = new Map<string, { count: number; lat: number; lng: number }>();
  for (const p of places) {
    if (!p.area) continue;
    const a = acc.get(p.area) ?? { count: 0, lat: 0, lng: 0 };
    a.count += 1;
    a.lat += p.latitude;
    a.lng += p.longitude;
    acc.set(p.area, a);
  }
  return [...acc.entries()]
    .map(([area, a]) => ({ area, count: a.count, lat: a.lat / a.count, lng: a.lng / a.count }))
    .sort((x, y) => y.count - x.count || x.area.localeCompare(y.area, "ja"));
}

export async function getPlaceById(id: string, clearance: string) {
  const clearanceOrder: ClearanceLevel[] = ["public", "internal", "confidential", "restricted"];
  const maxLevel = clearanceOrder.indexOf(clearance as ClearanceLevel);
  const allowedLevels = clearanceOrder.slice(0, maxLevel + 1);

  const [place, assets] = await Promise.all([
    withClearance(clearance, (tx) =>
      tx.place.findFirst({
        where: {
          id,
          classification: { in: allowedLevels.length > 0 ? allowedLevels : ["public"] },
        },
        include: { entity: true },
      })
    ),
    countPlaceAssets(id, clearance),
  ]);
  return place ? withEntityAssetCount(place, assets) : null;
}

export async function getPlaceByEntityId(entityId: string, clearance: string) {
  const clearanceOrder: ClearanceLevel[] = ["public", "internal", "confidential", "restricted"];
  const maxLevel = clearanceOrder.indexOf(clearance as ClearanceLevel);
  const allowedLevels = clearanceOrder.slice(0, maxLevel + 1);

  const [place, assets] = await Promise.all([
    withClearance(clearance, (tx) =>
      tx.place.findFirst({
        where: {
          entityId,
          classification: { in: allowedLevels.length > 0 ? allowedLevels : ["public"] },
        },
        include: { entity: true },
      })
    ),
    countEntityAssets(entityId, clearance),
  ]);
  return place ? withEntityAssetCount(place, assets) : null;
}

/** 聖地 ID から、そのエンティティに紐づく見える分のアセット数 (`countEntityAssets` と同じ数え方。聖地を引くのと並べるため) */
async function countPlaceAssets(placeId: string, clearance: string): Promise<number> {
  if (accessibleClassifications(clearance as ClearanceLevel).length === 0) return 0;
  const rows = await prismaInternal.$queryRaw<{ n: bigint }[]>(Prisma.sql`
    SELECT count(*) AS n
    FROM "Place" pl
    JOIN "AssetEntity" ae ON ae."entityId" = pl."entityId"
    JOIN "Asset" a ON a.id = ae."assetId"
    WHERE pl.id = ${placeId} AND ${classificationFilterSql(clearance)}`);
  return Number(rows[0]?.n ?? 0);
}
