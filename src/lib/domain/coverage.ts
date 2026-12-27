/**
 * 収集の管理（ソースごとの収集済みの日付・#253）と、データソースの素材導出。
 * 素材導出は /progress でも利用する。保護テーブルは withClearance 経由。
 *
 * 観点（Lens）× ソースの確認済み日付と観点ごとのチェック（#233）は #253 でやめた。
 * Lens / Coverage / LensItemCheck のテーブルと行は残すが、アプリから読み書きするコードは無い（シード CLI だけが Lens を作る）。
 */

import { talkDaysBounds } from "@/lib/clip-progress/talk-day";
import { ClearanceLevel, DataSourceKind, ItemRule, Prisma } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { accessibleClassifications, classificationFilterSql } from "@/lib/classification";
import { prismaInternal, withClearance, type TransactionClient } from "@/lib/db";
import { logAudit } from "./audit";
import {
  AUTO_SOURCE_MESSAGE,
  autoCollectedUntil,
  CoverageInputError,
  CoverageNotFoundError,
  CoveragePermissionError,
  heartbeatJobKey,
  parseCollectedUntil,
} from "@/lib/coverage/collection";

// ============================================================
// 日付正規化 (YYYY-MM-DD <-> Date(UTC 00:00))
// ============================================================

/** Date -> "YYYY-MM-DD"（UTC 基準）。null はそのまま null。 */
export function toDateOnlyString(d: Date | null | undefined): string | null {
  if (!d) return null;
  return d.toISOString().slice(0, 10);
}

/** "YYYY-MM-DD" -> Date(UTC 00:00)。空/undefined は null。不正な形式は例外。 */
export function parseDateOnly(s: string | null | undefined): Date | null {
  if (s == null || s === "") return null;
  const trimmed = s.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error(`Invalid date (expected YYYY-MM-DD): ${s}`);
  }
  const d = new Date(`${trimmed}T00:00:00.000Z`);
  if (isNaN(d.getTime())) throw new Error(`Invalid date: ${s}`);
  return d;
}

// ============================================================
// DataSource (データソース)
// ============================================================

export interface CreateDataSourceInput {
  key: string;
  name: string;
  kind: DataSourceKind;
  description?: string | null;
  sortOrder?: number;
  public?: boolean;
  classification?: ClearanceLevel;
  itemRule?: ItemRule;
  publisherPattern?: string | null;
  titlePattern?: string | null;
}

export interface UpdateDataSourceInput {
  name?: string;
  kind?: DataSourceKind;
  description?: string | null;
  sortOrder?: number;
  active?: boolean;
  public?: boolean;
  classification?: ClearanceLevel;
  itemRule?: ItemRule;
  publisherPattern?: string | null;
  titlePattern?: string | null;
  /** 手入力の収集済みの日付（YYYY-MM-DD）。null は未確認に戻す。自動のソースでは拒否する */
  collectedUntil?: string | null;
}

export async function listDataSources(clearance: string, includeInactive = true) {
  return withClearance(clearance, (tx) =>
    tx.dataSource.findMany({
      where: includeInactive ? {} : { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    })
  );
}

export async function createDataSource(
  input: CreateDataSourceInput,
  clearance: string,
  actorId?: string | null
) {
  const key = input.key.trim();
  if (!/^[a-z][a-z0-9_]*$/.test(key)) {
    throw new Error("key は小文字英数字とアンダースコアのみ（先頭は英字）");
  }
  const ds = await withClearance(clearance, (tx) =>
    tx.dataSource.create({
      data: {
        key,
        name: input.name.trim(),
        kind: input.kind,
        description: input.description ?? null,
        sortOrder: input.sortOrder ?? 0,
        public: input.public ?? true,
        classification: input.classification ?? "internal",
        itemRule: input.itemRule ?? "manual",
        publisherPattern: input.publisherPattern ?? null,
        titlePattern: input.titlePattern ?? null,
      },
    })
  );

  await logAudit({
    actorId,
    action: "datasource.create",
    targetType: "DataSource",
    targetId: ds.id,
    metadata: { key: ds.key, name: ds.name },
  });

  return ds;
}

/**
 * key は作成後変更不可。渡されても無視する。
 * collectedUntil（手入力の収集済みの日付）は他の項目と同じ 1 回の update で書く。
 * 日付の検証と自動ソースの拒否を書き込みの前に済ませ、一部だけ保存されることを防ぐ。
 */
export async function updateDataSource(
  id: string,
  input: UpdateDataSourceInput,
  clearance: string,
  actorId?: string | null
) {
  const collectedUntil =
    input.collectedUntil === undefined ? undefined : parseCollectedUntil(input.collectedUntil);
  const ds = await withClearance(clearance, async (tx) => {
    if (collectedUntil !== undefined) {
      const found = await tx.dataSource.findUnique({ where: { id }, select: { key: true } });
      if (!found) throw new CoverageNotFoundError("データソースが見つかりません");
      if (heartbeatJobKey(found.key)) throw new CoverageInputError(AUTO_SOURCE_MESSAGE);
    }
    return tx.dataSource.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.public !== undefined ? { public: input.public } : {}),
        ...(input.classification !== undefined
          ? { classification: input.classification }
          : {}),
        ...(input.itemRule !== undefined ? { itemRule: input.itemRule } : {}),
        ...(input.publisherPattern !== undefined
          ? { publisherPattern: input.publisherPattern }
          : {}),
        ...(input.titlePattern !== undefined ? { titlePattern: input.titlePattern } : {}),
        ...(collectedUntil !== undefined
          ? { collectedUntil, collectedUntilUpdatedAt: new Date(), collectedUntilUpdatedById: actorId ?? null }
          : {}),
      },
    });
  });

  await logAudit({
    actorId,
    action: "datasource.update",
    targetType: "DataSource",
    targetId: ds.id,
    metadata: input as unknown as Record<string, unknown>,
  });

  return ds;
}

// ============================================================
// アイテム導出 (itemRule 別。SourceRecord/Asset から導出)
// ============================================================

export interface DerivedItem {
  itemKey: string; // url または "YYYY-MM-DD"
  itemDate: Date | null; // Date(UTC 00:00) or null
  itemTitle: string | null;
}

type DerivableSource = {
  id: string;
  itemRule: ItemRule;
  publisherPattern: string | null;
  titlePattern: string | null;
};

/**
 * `|` 区切りの複数 LIKE を OR で結合した条件を作る（v2.2）。空要素は無視。
 * 例: "A%|B%" → `(col LIKE 'A%' OR col LIKE 'B%')`。null/空/全要素空なら null。
 * colSql は固定のカラム参照フラグメント（Prisma.sql`sr.publisher` 等）を渡す。
 *
 * `inline` のときはパターンをバインド変数でなく文字列リテラルとして埋め込む。プリペアドステートメントは
 * 5 回目以降に汎用の計画へ切り替わることがあり、汎用の計画ではパターンの中身が見えないので
 * `LIKE 'Talk%'` の前方一致に索引 (`SourceRecord_publisher_pattern_idx`) を使えなくなる。
 * 埋め込むのは standard_conforming_strings が on (Postgres の既定) の前提で `'` を `''` に重ねるだけ。
 */
function likeOrSql(colSql: Prisma.Sql, pattern: string | null | undefined, inline = false): Prisma.Sql | null {
  const parts = (pattern ?? "")
    .split("|")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0) return null;
  const ors = parts.map((p) =>
    inline ? Prisma.sql`${colSql} LIKE ${Prisma.raw(sqlStringLiteral(p))}` : Prisma.sql`${colSql} LIKE ${p}`,
  );
  return Prisma.sql`(${Prisma.join(ors, " OR ")})`;
}

/** 文字列を SQL の文字列リテラルにする (standard_conforming_strings = on 前提)。NUL は Postgres が受け付けないので落とす */
export function sqlStringLiteral(s: string): string {
  return `'${s.replace(/\u0000/g, "").replace(/'/g, "''")}'`;
}

/**
 * SourceRecord (別名 sr) の publisher/title に対するパターン条件を返す（`|` OR 対応）。
 * deriveItems と items エンリッチの両方で同じ絞り込みを共有するためエクスポートする。
 * `inline` は likeOrSql を参照 (/status の鮮度チェックで、索引を確実に使わせるため)。
 */
export function sourcePatternConds(
  ds: {
    publisherPattern: string | null;
    titlePattern: string | null;
  },
  opts: { inline?: boolean } = {},
): Prisma.Sql[] {
  const out: Prisma.Sql[] = [];
  const p = likeOrSql(Prisma.sql`sr.publisher`, ds.publisherPattern, opts.inline);
  const t = likeOrSql(Prisma.sql`sr.title`, ds.titlePattern, opts.inline);
  if (p) out.push(p);
  if (t) out.push(t);
  return out;
}

/** トークの「JST 壁時計の日付」式（Asset 別名 a を前提）。deriveItems/エンリッチで共有。 */
export const TALK_DAY_SQL = Prisma.sql`(((a."canonicalDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date)`;

/**
 * 日付キーでトークを絞る条件。`TALK_DAY_SQL` との文字列比較は索引が効かず 1 回 5 秒かかるので、
 * `canonicalDate` の範囲を足して索引で先に絞る (実測 4〜5 秒 → 50〜150ms)。
 */
export function talkDaysSql(days: string[]): Prisma.Sql {
  const bounds = talkDaysBounds(days);
  if (!bounds) return Prisma.sql`FALSE`;
  return Prisma.sql`a."canonicalDate" >= ${bounds.start.toISOString()}::text::timestamp
    AND a."canonicalDate" < ${bounds.end.toISOString()}::text::timestamp
    AND ${TALK_DAY_SQL}::text = ANY(${days})`;
}

/** パターンに合う出どころがあるアセットか (Asset 別名 a を前提) */
export function assetFromSourceSql(ds: { publisherPattern: string | null; titlePattern: string | null }): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "SourceRecord" sr WHERE ${Prisma.join([Prisma.sql`sr."assetId" = a.id`, ...sourcePatternConds(ds)], " AND ")}
  )`;
}

/** 指定した日のうち、トークのある日。範囲が狭いので、当たる行をまとめて読んでよい */
function talkDaysOnlySql(ds: DerivableSource, days: string[]): Prisma.Sql {
  return Prisma.sql`
    SELECT ${TALK_DAY_SQL}::text AS "itemKey", ${TALK_DAY_SQL} AS "itemDate", NULL::text AS "itemTitle"
    FROM "Asset" a
    JOIN "SourceRecord" sr ON sr."assetId" = a.id
    WHERE ${Prisma.join([Prisma.sql`a."canonicalDate" IS NOT NULL`, ...sourcePatternConds(ds), talkDaysSql(days)], " AND ")}
    GROUP BY ${TALK_DAY_SQL}
  `;
}

/**
 * トークのある日の全部。新しい日から「その日より前で、いちばん新しいトーク」を 1 件ずつ拾う。
 * 全件を JOIN して日ごとにまとめると、約 12 万件の素材と出どころを 1 件ずつ (RLS の判定つきで) 読み、
 * DB のメモリに載っていないと 11〜22 秒かかる。欲しいのは日の一覧だけなので、`canonicalDate` の索引で
 * 1 日 1 件だけ読めば足りる (657 日で 20 ミリ秒ほど)。
 * トークが 1 件も見えない人では索引を最後までたどるが、RLS で先に落ちるので出どころは読まない。
 * 新しい順にたどるのは、時刻の無い素材が 0:00 に固まっていて、古い順だと読み飛ばす行が増えるため。
 */
function allTalkDaysSql(ds: DerivableSource): Prisma.Sql {
  const isTalk = assetFromSourceSql(ds);
  return Prisma.sql`
    WITH RECURSIVE latest AS (
      (SELECT a."canonicalDate" AS at FROM "Asset" a
       WHERE a."canonicalDate" IS NOT NULL AND ${isTalk}
       ORDER BY a."canonicalDate" DESC LIMIT 1)
      UNION ALL
      SELECT (SELECT a."canonicalDate" FROM "Asset" a
              WHERE a."canonicalDate" < date_trunc('day', l.at + interval '9 hours') - interval '9 hours' AND ${isTalk}
              ORDER BY a."canonicalDate" DESC LIMIT 1)
      FROM latest l WHERE l.at IS NOT NULL
    )
    SELECT (at + interval '9 hours')::date::text AS "itemKey", (at + interval '9 hours')::date AS "itemDate", NULL::text AS "itemTitle"
    FROM latest WHERE at IS NOT NULL
  `;
}

/**
 * DataSource のアイテムを導出する（itemRule 別）。withClearance の tx 経由で呼ぶこと
 * （Asset/SourceRecord の RLS が効く）。返り値は itemDate 昇順（null は末尾）でソート済み。
 *
 * - blog_url / source_url: publisher/title パターンに一致する SourceRecord を url で distinct。
 *   itemDate = その url の Asset.canonicalDate(無ければ publishedAt) の min。itemTitle = 代表 title。
 * - talk_date: パターンに一致する Asset の canonicalDate を日単位で distinct。itemTitle = "トーク YYYY-MM-DD"。
 * - manual: 空リスト。
 *
 * opts.onlyKeys を渡すと導出を対象 itemKey に絞る（トグルのスナップショット取得用）。
 */
export async function deriveItems(
  tx: TransactionClient,
  ds: DerivableSource,
  opts: { onlyKeys?: string[] } = {}
): Promise<DerivedItem[]> {
  const { onlyKeys } = opts;
  if (ds.itemRule === "manual") return [];
  if (onlyKeys && onlyKeys.length === 0) return [];

  let rows: DerivedItem[];

  // 日付バケットは JST 基準。canonicalDate/publishedAt は「UTC 実時刻の naive timestamp」で
  // 保存されているため、素の ::date（=UTC日付）だと JST 0〜9時のデータが前日に落ちる
  // （実測: トーク26,794件中1,515件≒5.7%がずれる）。AT TIME ZONE で JST の壁時計に直してから date 化する。
  if (ds.itemRule === "talk_date") {
    rows = await tx.$queryRaw<DerivedItem[]>(onlyKeys ? talkDaysOnlySql(ds, onlyKeys) : allTalkDaysSql(ds));
    for (const r of rows) r.itemTitle = `トーク ${r.itemKey}`;
  } else {
    // blog_url / source_url — SourceRecord を url で distinct
    const conds: Prisma.Sql[] = [
      Prisma.sql`sr.url IS NOT NULL AND sr.url <> ''`,
      ...sourcePatternConds(ds),
    ];
    if (onlyKeys) conds.push(Prisma.sql`sr.url = ANY(${onlyKeys})`);
    rows = await tx.$queryRaw<DerivedItem[]>`
      SELECT sr.url                                                  AS "itemKey",
             ((MIN(COALESCE(a."canonicalDate", sr."publishedAt")) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date AS "itemDate",
             MAX(NULLIF(sr.title, ''))                               AS "itemTitle"
      FROM "SourceRecord" sr
      JOIN "Asset" a ON a.id = sr."assetId"
      WHERE ${Prisma.join(conds, " AND ")}
      GROUP BY sr.url
    `;
  }

  // itemDate 昇順（null は末尾）、tiebreak は itemKey 昇順
  rows.sort((a, b) => {
    if (a.itemDate && b.itemDate) {
      const d = a.itemDate.getTime() - b.itemDate.getTime();
      if (d !== 0) return d;
    } else if (a.itemDate && !b.itemDate) {
      return -1;
    } else if (!a.itemDate && b.itemDate) {
      return 1;
    }
    return a.itemKey < b.itemKey ? -1 : a.itemKey > b.itemKey ? 1 : 0;
  });

  return rows;
}

export function itemRuleIsUrl(rule: ItemRule): boolean {
  return rule === "blog_url" || rule === "source_url";
}

// ============================================================
// 導出キャッシュ (getDerivedItems)
// ============================================================

/** unstable_cache は JSON シリアライズするため Date を文字列で保持する内部形。 */
interface SerializedDerivedItem {
  itemKey: string;
  itemDate: string | null; // YYYY-MM-DD
  itemTitle: string | null;
}

/**
 * 導出 tx のタイムアウト。ブログなど URL 系の導出は全件の JOIN で、本番で Postgres の
 * キャッシュが冷えていると既定 15s を超えうる（トークは allTalkDaysSql で軽くした。2026-12-27）。
 */
const DERIVE_TX_TIMEOUT_MS = 30_000;

/** 自前の小さい withClearance tx で1ソース分だけ導出する（大きい tx に相乗りしない）。 */
async function computeDerivedItemsSerialized(
  sourceKey: string,
  clearance: string
): Promise<SerializedDerivedItem[]> {
  return withClearance(
    clearance,
    async (tx) => {
      const ds = await tx.dataSource.findUnique({ where: { key: sourceKey } });
      if (!ds) return [];
      const items = await deriveItems(tx, ds);
      return items.map((i) => ({
        itemKey: i.itemKey,
        itemDate: toDateOnlyString(i.itemDate),
        itemTitle: i.itemTitle,
      }));
    },
    { timeout: DERIVE_TX_TIMEOUT_MS }
  );
}

/** getDerivedItems のキャッシュタグ */
export const DERIVED_ITEMS_TAG = "coverage-derived-items";

/**
 * ソースの導出アイテムをキャッシュ付きで返す（v2.2 P2028 対策）。
 *
 * ブログの導出は重い集約で、Postgres のキャッシュが冷えていると withClearance の
 * 既定 15s を超えうるため、導出は**キャッシュ付きの独立した小さいトランザクション**
 * （タイムアウト DERIVE_TX_TIMEOUT_MS）で実行し、呼び出し側（/progress）の tx には相乗りさせない。
 * アイテム集合は素材の取り込みでしか変わらないので TTL（90秒）任せ。ソースの導出設定を変えたときは
 * DERIVED_ITEMS_TAG を revalidateTag する。
 * key は source×clearance（RLS の見え方が clearance で変わるため）。
 */
export async function getDerivedItems(
  sourceKey: string,
  clearance: string
): Promise<DerivedItem[]> {
  const cached = unstable_cache(
    () => computeDerivedItemsSerialized(sourceKey, clearance),
    ["coverage-derived-items", sourceKey, clearance],
    { revalidate: 90, tags: [DERIVED_ITEMS_TAG] }
  );
  const rows = await cached();
  // キャッシュ経由は JSON 化されるので Date に復元する
  return rows.map((r) => ({
    itemKey: r.itemKey,
    itemDate: parseDateOnly(r.itemDate),
    itemTitle: r.itemTitle,
  }));
}


// ============================================================
// 収集済みの日付（ソースごと・#253）
// ============================================================

export interface CollectionSourceDTO {
  id: string;
  key: string;
  name: string;
  kind: DataSourceKind;
  description: string | null;
  sortOrder: number;
  active: boolean;
  public: boolean;
  classification: ClearanceLevel;
  itemRule: ItemRule;
  publisherPattern: string | null;
  titlePattern: string | null;
  /** 収集済みの日付（YYYY-MM-DD・JST）。null は未確認 */
  collectedUntil: string | null;
  /** bot のハートビートで出すソース。null なら手入力 */
  auto: { jobKey: string; jobName: string | null; lastOkAt: string | null; lastStatus: "ok" | "error" | null } | null;
  /** 手入力のソースの最終設定。auto のソースでは null */
  manual: { updatedAt: string | null; updatedByName: string | null } | null;
}

/**
 * ソースごとの収集済みの日付。publicOnly は公開・有効なソースだけを返す。
 * Job / User は非保護テーブルなので同じ tx で読んでよい。
 */
export async function getCollectionStatus(
  clearance: string,
  options: { publicOnly?: boolean } = {}
): Promise<CollectionSourceDTO[]> {
  const { publicOnly = false } = options;
  return withClearance(clearance, async (tx) => {
    const sources = await tx.dataSource.findMany({
      // 公開サイトに名前を出すので、API キーのクリアランスに関わらず internal 以下に限る
      where: publicOnly ? { public: true, active: true, classification: { in: ["public", "internal"] } } : {},
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    });
    const jobKeys = [...new Set(sources.flatMap((s) => heartbeatJobKey(s.key) ?? []))];
    const userIds = [...new Set(sources.flatMap((s) => s.collectedUntilUpdatedById ?? []))];
    const [jobs, users] = await Promise.all([
      jobKeys.length
        ? tx.job.findMany({ where: { key: { in: jobKeys } }, select: { key: true, name: true, lastOkAt: true, lastStatus: true } })
        : [],
      userIds.length && !publicOnly
        ? tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [],
    ]);
    const jobByKey = new Map(jobs.map((j) => [j.key, j]));
    const userName = new Map(users.map((u) => [u.id, u.name]));
    return sources.map((s): CollectionSourceDTO => {
      const jobKey = heartbeatJobKey(s.key);
      const job = jobKey ? jobByKey.get(jobKey) ?? null : null;
      return {
        id: s.id, key: s.key, name: s.name, kind: s.kind, description: s.description, sortOrder: s.sortOrder,
        active: s.active, public: s.public, classification: s.classification, itemRule: s.itemRule,
        publisherPattern: s.publisherPattern, titlePattern: s.titlePattern,
        collectedUntil: jobKey ? autoCollectedUntil(job?.lastOkAt) : toDateOnlyString(s.collectedUntil),
        auto: jobKey ? {
          jobKey,
          // 報告側が name を省くと Job.name は key になる
          jobName: job && job.name !== job.key ? job.name : null,
          lastOkAt: job?.lastOkAt?.toISOString() ?? null,
          lastStatus: job?.lastStatus ?? null,
        } : null,
        manual: jobKey ? null : {
          updatedAt: s.collectedUntilUpdatedAt?.toISOString() ?? null,
          updatedByName: s.collectedUntilUpdatedById ? userName.get(s.collectedUntilUpdatedById) ?? null : null,
        },
      };
    });
  });
}

export interface SourceItemStats {
  count: number;
  latestDate: string | null;
}

export type SourceStatsMap = Record<string, SourceItemStats>;

type StatsSource = DerivableSource & { key: string };

/** 数え直しの問い合わせ 1 本の上限と、全ソースぶんのトランザクションの上限 */
const STATS_STATEMENT_TIMEOUT = "30s";
const STATS_TX_TIMEOUT_MS = 45_000;
/** 数え直しが成功も失敗もせずに止まったとき (接続が切れたなど) に、次の数え直しを通すまでの長さ */
const STATS_GIVE_UP_MS = 90_000;
/** この秒数より新しい値は、そのまま使う */
const STATS_FRESH_SECONDS = 90;
/** 数え直しに失敗したとき、前の値を出し続けてよい長さ。過ぎたら「数え直せない」と出す */
const STATS_MAX_STALE_MS = 60 * 60 * 1000;

/**
 * URL 系のソースの件数と最新日。`deriveItems` の結果を数えたものと同じ値を、1 行で返す。
 * RLS 越しだと、どのソースでも URL のある出どころ (約 7 万件) を全部、権限の判定つきで読む。
 * RLS をバイパスし、publisher の索引で候補を引いてから、親 Asset の区分で明示的に絞る (出どころの RLS と同じ条件)。
 */
async function countUrlItems(tx: Prisma.TransactionClient, ds: StatsSource, clearance: string): Promise<SourceItemStats> {
  const conds = [
    Prisma.sql`sr.url IS NOT NULL AND sr.url <> ''`,
    ...sourcePatternConds(ds, { inline: true }),
    classificationFilterSql(clearance),
  ];
  const [row] = await tx.$queryRaw<{ count: number; latest: string | null }[]>`
    SELECT count(*)::int AS count, ((max(u.at) + interval '9 hours')::date)::text AS latest
    FROM (
      SELECT MIN(COALESCE(a."canonicalDate", sr."publishedAt")) AS at
      FROM "SourceRecord" sr JOIN "Asset" a ON a.id = sr."assetId"
      WHERE ${Prisma.join(conds, " AND ")}
      GROUP BY sr.url
    ) u
  `;
  return { count: row.count, latestDate: row.latest };
}

/** 全ソースを、接続 1 本で順番に数える */
async function computeSourceStats(sources: StatsSource[], clearance: string): Promise<SourceStatsMap> {
  if (accessibleClassifications(clearance as ClearanceLevel).length === 0) {
    return Object.fromEntries(sources.map((s) => [s.key, { count: 0, latestDate: null }]));
  }
  const out: SourceStatsMap = {};
  await prismaInternal.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('statement_timeout', ${STATS_STATEMENT_TIMEOUT}, true)`;
    for (const s of sources.filter((x) => itemRuleIsUrl(x.itemRule))) out[s.key] = await countUrlItems(tx, s, clearance);
  }, { timeout: STATS_TX_TIMEOUT_MS, maxWait: 10_000 });
  // トークは日の一覧を索引で引けて軽い
  for (const s of sources.filter((x) => x.itemRule === "talk_date")) {
    const days = await withClearance(clearance, (tx) => deriveItems(tx, s));
    out[s.key] = { count: days.length, latestDate: toDateOnlyString(days.at(-1)?.itemDate) };
  }
  return out;
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("数え直しが終わらない")), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

interface CountedStats { countedAt: number; stats: SourceStatsMap }

/** 走っている数え直し。unstable_cache はリクエストをまたいで重複を防がないので、同じ数え直しはここで相乗りさせる */
const countingStats = new Map<string, Promise<CountedStats>>();
/** 権限が違っても、1 インスタンスで走る数え直しは 1 本だけにする (接続を 1 本しか使わない) */
let statsLane: Promise<unknown> = Promise.resolve();

function countSourceStats(id: string, sources: StatsSource[], clearance: string): Promise<CountedStats> {
  const running = countingStats.get(id);
  if (running) return running;
  const started = statsLane
    .then(() => withDeadline(computeSourceStats(sources, clearance), STATS_GIVE_UP_MS))
    .then((stats) => ({ countedAt: Date.now(), stats }))
    .finally(() => countingStats.delete(id));
  statsLane = started.catch(() => {});
  countingStats.set(id, started);
  return started;
}

export interface SourceStatsView {
  /** 描画ごとに変わる印。画面の更新が数え直しを待たないよう、前の値から出し直すのに使う */
  renderedAt: number;
  /** すぐ出せる前の値 */
  previous: SourceStatsMap | null;
  /** 数え直した値。数え直しが要らなければ前の値のまま。失敗して、前の値も古すぎれば null */
  latest: Promise<SourceStatsMap | null>;
}

/**
 * 最新の取り込み日と件数（/coverage の参考表示）。失敗しても投げない（画面ごと落とさない）。
 *
 * 前はソースごとに unstable_cache を分けて「同時に 3 本まで」にしていたが、期限切れの unstable_cache は
 * 古い値をすぐ返して裏で作り直すので上限が効かず、11 ソースぶんの導出が一斉に走って接続 10 本を使い切り、
 * すぐ開き直した画面が接続待ち 10 秒で落ちていた (2026-12-27)。控えは全ソースで 1 つにする。
 */
export async function getSourceItemStats(
  all: (StatsSource & { active: boolean })[],
  clearance: string
): Promise<SourceStatsView> {
  const sources = all
    .filter((s) => s.active && s.itemRule !== "manual")
    .map(({ id, key, itemRule, publisherPattern, titlePattern }) => ({ id, key, itemRule, publisherPattern, titlePattern }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  // 導出の設定も鍵に入れる。設定を変えたあとに、変える前の数え直しへ相乗りしない
  const id = JSON.stringify([clearance, sources]);
  try {
    const cached = await unstable_cache(
      () => countSourceStats(id, sources, clearance),
      ["coverage-source-stats", id],
      { revalidate: STATS_FRESH_SECONDS, tags: [DERIVED_ITEMS_TAG] }
    )();
    // 期限切れなら、上の呼び出しが裏で数え直しを始めている
    const recount = countingStats.get(id);
    const tooOld = Date.now() - cached.countedAt > STATS_MAX_STALE_MS;
    return {
      renderedAt: Date.now(),
      previous: cached.stats,
      latest: recount
        ? recount.then((r) => r.stats, () => (tooOld ? null : cached.stats))
        : Promise.resolve(cached.stats),
    };
  } catch (error) {
    console.error("coverage stats failed", error instanceof Error ? error.name : "unknown");
    return { renderedAt: Date.now(), previous: null, latest: Promise.resolve(null) };
  }
}

/**
 * 手入力の収集済みの日付を設定する。null は未確認に戻す。
 * ハートビートで出すソースは手入力できない。見えないソース（RLS）は見つからない扱い。
 */
export async function setCollectedUntil(
  dataSourceKey: string,
  value: string | null,
  clearance: string,
  actorId?: string | null
) {
  if (heartbeatJobKey(dataSourceKey)) {
    throw new CoverageInputError(AUTO_SOURCE_MESSAGE);
  }
  const collectedUntil = parseCollectedUntil(value);
  const ds = await withClearance(clearance, async (tx) => {
    const found = await tx.dataSource.findUnique({ where: { key: dataSourceKey }, select: { id: true } });
    if (!found) throw new CoverageNotFoundError("データソースが見つかりません");
    return tx.dataSource.update({
      where: { id: found.id },
      data: { collectedUntil, collectedUntilUpdatedAt: new Date(), collectedUntilUpdatedById: actorId ?? null },
    });
  }).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2004", "P2025"].includes(error.code)
      || error instanceof Error && /row-level security/i.test(error.message)) {
      throw new CoveragePermissionError("現在の閲覧範囲では、このソースの収集済みの日付を更新できません");
    }
    throw error;
  });
  await logAudit({
    actorId, action: "datasource.collected_until", targetType: "DataSource", targetId: ds.id,
    metadata: { key: ds.key, collectedUntil: toDateOnlyString(ds.collectedUntil) },
  });
  return ds;
}

// ============================================================
// Summary（公開サイトの /status 用）
// ============================================================

export interface CoverageSummaryDTO {
  generatedAt: string;
  sources: { key: string; name: string; collectedUntil: string | null; auto: boolean }[];
}

/** 公開・有効なソースの収集済みの日付。手入力の設定者・内部の設定は出さない。 */
export async function getSummary(clearance: string): Promise<CoverageSummaryDTO> {
  const sources = await getCollectionStatus(clearance, { publicOnly: true });
  return {
    generatedAt: new Date().toISOString(),
    sources: sources.map((s) => ({ key: s.key, name: s.name, collectedUntil: s.collectedUntil, auto: s.auto !== null })),
  };
}
