import { unstable_cache } from "next/cache";
import { Prisma, type AssetKind, type ClearanceLevel, type DataSource } from "@prisma/client";
import { withClearance, withSession, type TransactionClient } from "@/lib/db";
import { assertClearance, isAboveClearance } from "@/lib/classification";
import { assetFromSourceSql, deriveItems, sourcePatternConds, TALK_DAY_SQL, talkDaysSql, toDateOnlyString, type DerivedItem } from "./coverage";
import { getSourceAuthorKeys, getSourceMentionKeys } from "./coverage-items";
import { logAudit } from "./audit";
import { readDoneViewpoints } from "./clip-viewpoints";
import { MATERIAL_VIEWPOINT } from "@/lib/look-back/blogs";
import {
  MATERIAL_SOURCE_KEYS, deriveRadioItems, isMaterialSourceKey, itemKeysForAsset, mergeUrlItems,
  radioItemMatchesAsset, textAssetIdOfKey, textAssetKey, type MaterialAsset, type MaterialItem, type MaterialSourceKey, type UrlMaterial,
} from "@/lib/clip-progress/material-items";
import { isTeitenKey, TEITEN_WORDS, teitenMarkKey } from "@/lib/watch/teiten";

interface Actor { id: string; clearance: string }
export class MaterialProgressInputError extends Error {}
export class MaterialProgressPermissionError extends Error {}

/** 見えない同一キーへの upsert は、既存行の存在や機密レベルを返さずに拒否する。 */
function isPermissionConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2004", "P2025"].includes(error.code)) return true;
  return error instanceof Error && /row-level security/i.test(error.message);
}
async function radioItems(tx: TransactionClient): Promise<MaterialItem[]> {
  const articles = await tx.article.findMany({
    where: { title: { endsWith: "ラジオ出演一覧" } },
    select: { shortId: true, title: true, body: true },
  });
  return deriveRadioItems(articles);
}

async function getSource(key: string, clearance: string) {
  if (!isMaterialSourceKey(key)) throw new MaterialProgressInputError("データソースの指定が不正です");
  const source = await withClearance(clearance, (tx) => tx.dataSource.findUnique({ where: { key } }));
  if (!source) throw new MaterialProgressInputError("データソースが見つかりません");
  return source;
}

const toMaterial = (item: DerivedItem): MaterialItem => ({ ...item, itemDate: toDateOnlyString(item.itemDate) });

const urlCond = Prisma.sql`sr.url IS NOT NULL AND sr.url <> ''`;

/**
 * URL → 所属する素材 (#429)。同じ URL の本文アセット (kind=text) のうち最も古いものに寄せ、無ければ URL のまま。
 * RLS 越しに引くので、見えない本文アセットには寄せない。
 */
export async function urlMaterials(tx: TransactionClient, source: DataSource, urls: string[]): Promise<Map<string, UrlMaterial>> {
  const result = new Map<string, UrlMaterial>();
  if (!urls.length) return result;
  const rows = await tx.$queryRaw<{ url: string; textId: string | null; textTitle: string | null }[]>`
    SELECT sr.url AS url,
           (array_agg(a.id ORDER BY a."createdAt", a.id) FILTER (WHERE a.kind = 'text'))[1] AS "textId",
           (array_agg(a.title ORDER BY a."createdAt", a.id) FILTER (WHERE a.kind = 'text'))[1] AS "textTitle"
    FROM "SourceRecord" sr JOIN "Asset" a ON a.id = sr."assetId"
    WHERE ${Prisma.join([urlCond, Prisma.sql`sr.url = ANY(${urls})`, ...sourcePatternConds(source)], " AND ")}
    GROUP BY sr.url
  `;
  for (const r of rows) {
    result.set(r.url, r.textId ? { key: textAssetKey(r.textId), title: r.textTitle?.trim() || null } : { key: r.url, title: null });
  }
  return result;
}

/** 素材キー → そのキーに属しうる URL。本文アセットのキーはそのアセットの URL に展開する */
async function urlsForKeys(tx: TransactionClient, source: DataSource, keys: string[]): Promise<string[]> {
  const assetIds = keys.flatMap((k) => textAssetIdOfKey(k) ?? []);
  const urls = keys.filter((k) => !textAssetIdOfKey(k));
  if (assetIds.length) {
    const rows = await tx.$queryRaw<{ url: string }[]>`
      SELECT DISTINCT sr.url AS url FROM "SourceRecord" sr
      WHERE ${Prisma.join([urlCond, Prisma.sql`sr."assetId" = ANY(${assetIds})`, ...sourcePatternConds(source)], " AND ")}
    `;
    urls.push(...rows.map((r) => r.url));
  }
  return [...new Set(urls)];
}

/**
 * URL を起点に、本文アセットごとにまとめた素材を導出する。起点の URL と同じ本文アセットに属する
 * 別の URL (雑誌の Amazon と X の告知など) も引き足し、日付をそろえる。
 */
async function deriveUrlMaterials(
  tx: TransactionClient, source: DataSource, seedUrls: string[], { siblings: expand = true } = {},
): Promise<{ items: MaterialItem[]; byUrl: Map<string, UrlMaterial> }> {
  const byUrl = await urlMaterials(tx, source, seedUrls);
  const keys = new Set([...byUrl.values()].map((g) => g.key));
  const siblings = !expand ? [] : (await urlsForKeys(tx, source, [...keys].filter((k) => textAssetIdOfKey(k))))
    .filter((u) => !byUrl.has(u));
  if (siblings.length) {
    for (const [url, group] of await urlMaterials(tx, source, siblings)) if (keys.has(group.key)) byUrl.set(url, group);
  }
  const derived = byUrl.size ? (await deriveItems(tx, source, { onlyKeys: [...byUrl.keys()] })).map(toMaterial) : [];
  return { items: mergeUrlItems(derived, byUrl), byUrl };
}

/** 指定キーの素材だけを導出する (手動対象の引き足し・保存時の再導出)。ラジオは呼び出し側で扱う */
async function deriveMaterialsByKeys(tx: TransactionClient, source: DataSource, keys: string[]): Promise<MaterialItem[]> {
  if (!keys.length) return [];
  if (source.itemRule === "talk_date") return (await deriveItems(tx, source, { onlyKeys: keys })).map(toMaterial);
  const wanted = new Set(keys);
  // urlsForKeys が本文アセットの URL を全部返すので、同じ本文アセットの別 URL を引き直さない。
  // URL のキーが本文アセットに属する場合は、まとめた後のキーが違うので下で落ちる (2 重に数えない)
  const { items } = await deriveUrlMaterials(tx, source, await urlsForKeys(tx, source, keys), { siblings: false });
  return items.filter((i) => wanted.has(i.itemKey));
}

/**
 * 自動で分母に入る素材。ラジオ (出演一覧の行) は全件 (トークは `listNinaTalkDays` が数える)。
 * それ以外はソース全体 (ブログなら全メンバー約 3,000 本) を導出せず、本人著 ∪ 言及の
 * キーだけを url で引く。全体の導出は冷えた DB で数秒かかる。
 * キャッシュのキーに済の状態を含めない (含めると済を押すたびに外れる)。
 */
async function getAutomaticMaterials(
  source: DataSource, clearance: string,
): Promise<{ items: MaterialItem[]; automatic: string[] }> {
  if (source.key === "radio") {
    const items = await withClearance(clearance, radioItems);
    return { items, automatic: items.map((i) => i.itemKey) };
  }
  // 導出元の getDerivedItems と同じ寿命・タグ
  return unstable_cache(async () => {
    const [authors, mentions] = await Promise.all([
      getSourceAuthorKeys(source.key, clearance), getSourceMentionKeys(source.key, clearance),
    ]);
    const { items, byUrl } = await withClearance(
      clearance, (tx) => deriveUrlMaterials(tx, source, [...new Set([...authors, ...mentions])]), { timeout: 30_000 },
    );
    // 本人著・言及は URL で判定するので、所属する本文アセットのキーに読み替える
    const keyOf = (urls: string[]) => [...new Set(urls.flatMap((u) => byUrl.get(u)?.key ?? []))];
    return { items, automatic: keyOf([...authors, ...mentions]) };
  }, ["material-automatic-items-v4", source.key, clearance], { revalidate: 90, tags: ["coverage-derived-items"] })();
}

/** ページ分のアセットだけを一括取得する。URL の重複 SourceRecord でクリップを水増ししない。 */
async function assetsForItems(tx: TransactionClient, source: DataSource, items: MaterialItem[]): Promise<Map<string, MaterialAsset[]>> {
  const result = new Map<string, MaterialAsset[]>();
  if (!items.length) return result;
  let ids: { id: string }[];
  let urls: string[] | null = null;
  if (source.key === "radio") {
    const dates = [...new Set(items.flatMap((i) => i.itemDate ? [i.itemDate] : []))];
    const urls = [...new Set(items.flatMap((i) => i.sourceUrls ?? []))];
    ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT sr."assetId" AS id FROM "SourceRecord" sr WHERE sr.url = ANY(${urls})
      UNION
      SELECT a.id FROM unnest(${dates}::text[]) AS d(day) JOIN "Asset" a
        ON a."canonicalDate" >= d.day::date::timestamp - interval '9 hours' AND a."canonicalDate" < d.day::date::timestamp + interval '15 hours'
    `;
  } else {
    const keys = items.map((i) => i.itemKey);
    let match: Prisma.Sql;
    if (source.itemRule === "talk_date") match = talkDaysSql(keys);
    else {
      urls = await urlsForKeys(tx, source, keys);
      match = Prisma.sql`sr.url = ANY(${urls})`;
    }
    ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT a.id FROM "Asset" a JOIN "SourceRecord" sr ON sr."assetId" = a.id
      WHERE ${Prisma.join([match, ...sourcePatternConds(source)], " AND ")}
    `;
  }
  const assets = ids.length ? await tx.asset.findMany({
    where: { id: { in: ids.map((i) => i.id) } },
    select: {
      id: true, kind: true, title: true, canonicalDate: true, classification: true,
      sourceRecords: { select: { url: true, title: true, publisher: true } },
    },
  }) : [];
  const byKey = new Map(items.map((i) => [i.itemKey, i]));
  const byUrl = urls ? await urlMaterials(tx, source, urls) : null;
  for (const asset of assets) {
    const keys = source.key === "radio"
      ? items.filter((i) => radioItemMatchesAsset(i, asset)).map((i) => i.itemKey)
      : [...new Set(itemKeysForAsset(source, asset).map((k) => byUrl?.get(k)?.key ?? k))];
    for (const key of keys) {
      if (byKey.has(key)) result.set(key, [...(result.get(key) ?? []), asset]);
    }
  }
  return result;
}

/** 数える素材 1 件。`assets` はクリップが付きうるアセット */
export interface CountedMaterial { itemKey: string; itemDate: string | null; title: string; assets: string[]; kinds: Partial<Record<AssetKind, number>> }

/**
 * 自動で数えに入る素材と、それぞれのアセット。新しい順。「どこまで済んだか」の表 (look-back-progress.ts) が使う。
 * 収集元が無い・見えないときは空
 */
export async function listCountedMaterials(clearance: string, sourceKey: MaterialSourceKey): Promise<CountedMaterial[]> {
  const source = await withClearance(clearance, (tx) => tx.dataSource.findUnique({ where: { key: sourceKey } }));
  if (!source || source.itemRule === "talk_date") return [];
  const { items, automatic } = await getAutomaticMaterials(source, clearance);
  const keys = new Set(automatic);
  return withAssets(source, items.filter((i) => keys.has(i.itemKey)), clearance);
}

/** 自動では入らないが、印の付いている素材。印を外せば数からも外れる */
export async function listMarkedMaterials(clearance: string, sourceKey: MaterialSourceKey, itemKeys: string[]): Promise<CountedMaterial[]> {
  if (itemKeys.length === 0 || sourceKey === "radio") return [];
  const source = await withClearance(clearance, (tx) => tx.dataSource.findUnique({ where: { key: sourceKey } }));
  if (!source || source.itemRule === "talk_date") return [];
  return withAssets(source, await withClearance(clearance, (tx) => deriveMaterialsByKeys(tx, source, itemKeys)), clearance);
}

async function withAssets(source: DataSource, items: MaterialItem[], clearance: string): Promise<CountedMaterial[]> {
  const assets = await withClearance(clearance, (tx) => assetsForItems(tx, source, items), { timeout: 30_000 });
  return items
    .map((i): CountedMaterial => {
      const own = assets.get(i.itemKey) ?? [];
      const kinds: CountedMaterial["kinds"] = {};
      for (const a of own) kinds[a.kind] = (kinds[a.kind] ?? 0) + 1;
      return { itemKey: i.itemKey, itemDate: i.itemDate, title: (i.itemTitle ?? own[0]?.title ?? "").trim(), assets: own.map((a) => a.id), kinds };
    })
    .sort(byNewest);
}

/** 新しい順。日付の無いものは最後 */
export const byNewest = (a: Pick<CountedMaterial, "itemDate" | "itemKey">, b: Pick<CountedMaterial, "itemDate" | "itemKey">) =>
  (b.itemDate ?? "").localeCompare(a.itemDate ?? "") || a.itemKey.localeCompare(b.itemKey);

/** キーの素材 1 件。見えない・無いなら null。数に入らない素材でも引ける */
export async function findMaterial(clearance: string, sourceKey: MaterialSourceKey, itemKey: string): Promise<(CountedMaterial & { urls: string[] }) | null> {
  return withClearance(clearance, async (tx) => {
    const source = await tx.dataSource.findUnique({ where: { key: sourceKey } });
    if (!source) return null;
    const item = (source.key === "radio" ? await radioItems(tx) : await deriveMaterialsByKeys(tx, source, [itemKey])).find((i) => i.itemKey === itemKey);
    if (!item) return null;
    const own = (await assetsForItems(tx, source, [item])).get(itemKey) ?? [];
    const urls = item.sourceUrls ?? own.flatMap((a) => a.sourceRecords.flatMap((s) => (s.url ? [s.url] : [])));
    return { ...item, title: (item.itemTitle ?? own[0]?.title ?? "").trim(), assets: own.map((a) => a.id), kinds: {}, urls: [...new Set(urls)] };
  });
}

/**
 * 保存するキーをその場で導出し直す。クライアントから機密レベルや任意の素材キーを受け取らない。
 * 「記事の素材」の観点は MaterialClipStatus、ほかの観点は ClipViewpointMark に置く。
 */
export async function setMaterialClipProgress(
  user: Actor, sourceKey: string, itemKey: string, done: boolean, viewpointId: string = MATERIAL_VIEWPOINT,
) {
  const source = await getSource(sourceKey, user.clearance);
  const result = await withClearance(user.clearance, async (tx) => {
    // 同じ素材の並行更新を直列化し、既存 classification の読み取りと保存を一体にする。
    // 初回の行なしもロックできる。ハッシュ衝突は待機を増やすだけで状態を混ぜない。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([sourceKey, itemKey])}, 0))`;
    const items = source.key === "radio" ? await radioItems(tx) : await deriveMaterialsByKeys(tx, source, [itemKey]);
    const item = items.find((i) => i.itemKey === itemKey);
    const loose = item ? [] : await looseVideos(tx, sourceKey, itemKey);
    if (!item && loose.length === 0) throw new MaterialProgressInputError("素材が見つかりません。一覧を更新してください");
    const assets = item ? ((await assetsForItems(tx, source, [item])).get(itemKey) ?? []) : loose;
    let classification = source.classification;
    for (const asset of assets) {
      if (isAboveClearance(asset.classification, classification)) classification = asset.classification;
    }
    assertClearance(user.clearance, classification);
    if (viewpointId !== MATERIAL_VIEWPOINT) {
      return setViewpointMark(tx, user, { viewpointId, dataSourceKey: sourceKey, itemKey }, classification, done);
    }
    const where = { dataSourceKey_itemKey: { dataSourceKey: sourceKey, itemKey } };
    const existing = await tx.materialClipStatus.findUnique({ where });
    if (existing && isAboveClearance(existing.classification, classification)) classification = existing.classification;
    assertClearance(user.clearance, classification);
    const data = { done, ...(done ? { included: true } : {}) };
    return tx.materialClipStatus.upsert({
      where,
      create: { dataSourceKey: sourceKey, itemKey, ...data, classification, updatedById: user.id },
      update: { ...data, classification, updatedById: user.id },
    });
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (isPermissionConflict(error)) throw new MaterialProgressPermissionError("現在の閲覧範囲では、この素材の共有進捗を更新できません");
    throw error;
  });
  await logAudit({ actorId: user.id, action: "material.clip-progress", targetType: viewpointId === MATERIAL_VIEWPOINT ? "MaterialClipStatus" : "ClipViewpointMark", targetId: result.id, metadata: { sourceKey, itemKey, viewpointId, done } });
}

// ---------- 動画 (docs/look-back-design.md) ----------

/**
 * どの収集元の素材にも当たらない動画 (MV・Blu-ray・出典の無い録画など) の印の置き場所。
 * 印の表は収集元を必ず持つので、キー `asset:<動画の id>` を借りて置く。この収集元の URL を持たない。
 * ミーグリの定点だけは `teiten:<日>` で (題に「定点」のあるミニライブは `teiten:<日>:live`)、同じ日の「にぃたんの所だけ」と「全体」が 1 つの印になる (あとから片方が増えても変わらない)
 */
const LOOSE_VIDEO_SOURCE: MaterialSourceKey = "official_ch";

async function looseVideos(tx: TransactionClient, sourceKey: string, itemKey: string): Promise<{ id: string; classification: ClearanceLevel }[]> {
  if (sourceKey !== LOOSE_VIDEO_SOURCE) return [];
  if (isTeitenKey(itemKey)) {
    const rows = await tx.$queryRaw<{ id: string; title: string; canonicalDate: Date | null; classification: ClearanceLevel }[]>`
      SELECT id, title, "canonicalDate", classification FROM "Asset"
      WHERE (${Prisma.join(TEITEN_WORDS.map((w) => Prisma.sql`title &@ ${w}`), " OR ")}) AND kind = 'video'
    `;
    return rows.filter((r) => teitenMarkKey(r.title, r.canonicalDate) === itemKey);
  }
  const id = textAssetIdOfKey(itemKey);
  return id ? tx.asset.findMany({ where: { id, kind: "video" }, select: { id: true, classification: true } }) : [];
}

export interface VideoMaterial { sourceKey: string; itemKey: string }

/**
 * 動画 → 印のキー。収集元の素材に当たるものは、収集元と同じキーになる。
 * 見えない動画は返さない
 */
export async function videoMaterials(tx: TransactionClient, assetIds: string[]): Promise<Map<string, VideoMaterial>> {
  if (assetIds.length === 0) return new Map();
  const assets = await tx.asset.findMany({
    where: { id: { in: assetIds }, kind: "video" },
    // 出典が 2 つある動画でも、いつも同じキーになるように並べる
    select: { id: true, kind: true, title: true, canonicalDate: true, classification: true, sourceRecords: { select: { url: true, title: true, publisher: true }, orderBy: { url: "asc" } } },
  });
  const sources = await tx.dataSource.findMany({ where: { key: { in: MATERIAL_SOURCE_KEYS.filter((k) => k !== "radio") }, itemRule: { not: "talk_date" } }, orderBy: { sortOrder: "asc" } });
  const out = new Map<string, VideoMaterial>();
  let left = assets;
  for (const source of sources) {
    const urlOf = new Map(left.flatMap((a) => { const url = itemKeysForAsset(source, a)[0]; return url ? [[a.id, url] as const] : []; }));
    if (urlOf.size === 0) continue;
    const byUrl = await urlMaterials(tx, source, [...new Set(urlOf.values())]);
    for (const [id, url] of urlOf) out.set(id, { sourceKey: source.key, itemKey: byUrl.get(url)?.key ?? url });
    left = left.filter((a) => !urlOf.has(a.id));
  }
  for (const a of left) out.set(a.id, { sourceKey: LOOSE_VIDEO_SOURCE, itemKey: teitenMarkKey(a.title, a.canonicalDate) ?? textAssetKey(a.id) });
  return out;
}

export async function setVideoClipProgress(user: Actor, assetId: string, done: boolean, viewpointId: string) {
  const at = (await withClearance(user.clearance, (tx) => videoMaterials(tx, [assetId]))).get(assetId);
  if (!at) throw new MaterialProgressInputError("動画が見つかりません。画面を読み込み直してください");
  await setMaterialClipProgress(user, at.sourceKey, at.itemKey, done, viewpointId);
}

/** 行がある = 済み。外すときに消えるのは、自分に見えている行だけ */
async function setViewpointMark(
  tx: TransactionClient, user: Actor, key: { viewpointId: string; dataSourceKey: string; itemKey: string }, classification: ClearanceLevel, done: boolean,
): Promise<{ id: string }> {
  const viewpoint = await tx.clipViewpoint.findUnique({ where: { id: key.viewpointId }, select: { archivedAt: true } });
  if (!viewpoint || viewpoint.archivedAt) throw new MaterialProgressInputError("この観点は使えません。画面を読み込み直してください");
  if (done) {
    const where = { viewpointId_dataSourceKey_itemKey: key };
    return tx.clipViewpointMark.upsert({ where, create: { ...key, classification, markedById: user.id }, update: { classification }, select: { id: true } });
  }
  await tx.clipViewpointMark.deleteMany({ where: key });
  return { id: [key.viewpointId, key.dataSourceKey, key.itemKey].join(" ") };
}

export interface AssetMaterialProgress extends MaterialItem {
  sourceKey: string;
  /** クリップし切った観点 → 付けた日時 */
  done: Record<string, string>;
}

/** アセット詳細でも同じ素材キーを逆引きする。トークはアセットの種類によらずその日全体。 */
export async function findMaterialClipProgressForAsset(assetId: string, clearance: string): Promise<AssetMaterialProgress[]> {
  return withClearance(clearance, async (tx) => {
    const asset = await tx.asset.findUnique({
      where: { id: assetId }, select: {
        id: true, kind: true, title: true, canonicalDate: true, classification: true,
        sourceRecords: { select: { url: true, title: true, publisher: true } },
      },
    });
    if (!asset) return [];
    const sources = await tx.dataSource.findMany({ where: { key: { in: [...MATERIAL_SOURCE_KEYS] } }, orderBy: { sortOrder: "asc" } });
    const found: (MaterialItem & { sourceKey: string })[] = [];
    for (const source of sources) {
      if (source.key === "radio") {
        for (const item of await radioItems(tx)) if (radioItemMatchesAsset(item, asset)) found.push({ ...item, sourceKey: source.key });
      } else if (source.itemRule === "talk_date") {
        for (const itemKey of itemKeysForAsset(source, asset)) found.push({
          sourceKey: source.key, itemKey, itemDate: itemKey, itemTitle: `トーク ${itemKey}`,
        });
      } else {
        const urls = itemKeysForAsset(source, asset);
        if (!urls.length) continue;
        // 同じ本文アセットに属する URL は 1 件にまとめる (#429)
        const groups = new Map([...(await urlMaterials(tx, source, urls)).values()].map((g) => [g.key, g]));
        for (const g of groups.values()) found.push({ sourceKey: source.key, itemKey: g.key, itemDate: null, itemTitle: g.title ?? asset.title });
      }
    }
    const out: AssetMaterialProgress[] = [];
    for (const sourceKey of new Set(found.map((i) => i.sourceKey))) {
      const items = found.filter((i) => i.sourceKey === sourceKey);
      const done = await readDoneViewpoints(tx, sourceKey, items.map((i) => i.itemKey));
      out.push(...items.map((i) => ({ ...i, done: done.get(i.itemKey) ?? {} })));
    }
    return out;
  });
}
