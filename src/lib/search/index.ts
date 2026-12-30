import { logIfSlow, prismaInternal, withClearance } from "@/lib/db";
import { accessibleClassifications, classificationFilterSql } from "@/lib/classification";
import { normalizeText, jstDayStart, jstDayEndExclusive } from "@/lib/utils";
import { Prisma, AssetKind, AssetStatus, ClearanceLevel, TrustLevel, SourceType } from "@prisma/client";
import { NINA_ENTITY_ID, type NinaAppearance } from "@/lib/nina";
import { buildSnippets } from "./snippets";

export interface SearchQuery {
  q: string;
  /** 題名にこの語が入ったものだけ。`q` は `/` でつなぐと「どれか」になるので、番組名と中身の語を両方満たすものはこれで絞る */
  titleIncludes?: string;
  target?: "all" | "assets" | "texts";
  kind?: AssetKind;
  /** Match assets of any of these kinds (OR semantics). Merged with `kind`. */
  kinds?: AssetKind[];
  status?: AssetStatus;
  trustLevel?: TrustLevel;
  sourceType?: SourceType;
  entityId?: string;
  entityIds?: string[];
  /**
   * entityIds の結合方法。
   * "any" (既定) = いずれかを含む (OR) / "all" = すべてを含む (AND)
   */
  entityMatch?: "any" | "all";
  /** Match assets where any of these entities is linked with roleLabel='author' (OR semantics). */
  authorIds?: string[];
  /**
   * 顔認識で写っている人物 (#396)。すべてが同じアセットに写っているものに絞る (AND)。
   * 人物タグ (AssetEntity) ではなく FaceDetection を見るので、ブログの書き手のタグでは当たらない
   */
  appearingIds?: string[];
  /** 坂井新奈が出ているか (#261)。unchecked = 坂井新奈が紐づかず「出ていない」も付いていない */
  ninaAppearance?: NinaAppearance;
  dateFrom?: Date;
  dateTo?: Date;
  page?: number;
  perPage?: number;
}

/** 広すぎて `statementTimeoutMs` を超えた検索 */
export class SearchTooBroadError extends Error {}

/** statement_timeout で打ち切られた ($queryRaw の失敗は P2010 で、元の番号は meta.code に入る) */
function isStatementTimeout(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.meta?.code === "57014";
}

export interface SearchResultItem {
  type: "asset" | "text";
  assetId: string;
  assetTitle: string;
  assetKind: AssetKind;
  assetStatus: AssetStatus;
  thumbnailUrl: string | null;
  storageUrl: string | null;
  snippets: string[];
  matchCount: number;
  matchField: string;
  /** Short preview of the asset body (e.g. トーク message), shown when the
   *  match itself isn't inside the body. Null when redundant. */
  bodyPreview: string | null;
  score: number;
  createdAt: Date;
  canonicalDate: Date | null;
  personNames: string[];
  tagNames: string[];
  /** 顔認識で写っている人物 (自動で付いた顔と人が確定した顔)。#396 */
  appearingNames: string[];
}

/**
 * 顔認識で「この人物が写っている」とみなす FaceDetection の条件。
 * 自動 (auto) は推定、人が見た顔 (confirmed / rejected) は人が付けた正解を使う。確認待ち (pending) は数えない
 */
function faceOf(entityId: Prisma.Sql) {
  return Prisma.sql`((f."status" = 'auto' AND f."predictedEntityId" = ${entityId})
    OR (f."status" IN ('confirmed', 'rejected') AND f."confirmedEntityId" = ${entityId}))`;
}

/** R2サムネイルがあればそれを使い、なければDriveプロキシにフォールバック */
function resolveImageUrl(
  thumbnailUrl: string | null,
  storageProvider: string | null,
  storageKey: string | null,
  kind: string
): string | null {
  // R2 サムネイルがあればそれを優先
  if (thumbnailUrl?.includes("/thumbnails/")) return thumbnailUrl;
  // Drive 画像はプロキシ経由。
  // 動画を混ぜてはいけない: storageKey は mp4 本体の fileId なので、プロキシは
  // video/mp4 を返し <img> では絶対に表示できない（かつ mp4 全体を毎回転送する）。
  // 動画のサムネイルは R2 に実体を置く方式に一本化した（src/cli/generate-thumbnails.ts）
  if (kind === "image" && storageProvider === "gdrive" && storageKey) {
    return `/api/drive-image/${storageKey}`;
  }
  return thumbnailUrl;
}

export interface SearchResult {
  items: SearchResultItem[];
  total: number;
  page: number;
  perPage: number;
}

/** 本文に埋め込まれた画像の目印 */
const IMG_TOKEN = /\{\{IMG:[a-zA-Z0-9_-]+\}\}/g;

/** Fetch person and tag entity names for a list of asset IDs */
async function getEntityNames(
  assetIds: string[],
  tx: Parameters<Parameters<typeof withClearance>[1]>[0]
): Promise<{ persons: Map<string, string[]>; tags: Map<string, string[]> }> {
  if (assetIds.length === 0)
    return { persons: new Map(), tags: new Map() };
  const rows = await tx.$queryRaw<
    Array<{ assetId: string; name: string; type: string }>
  >`
    SELECT ae."assetId", e."canonicalName" as name, e.type
    FROM "AssetEntity" ae
    JOIN "Entity" e ON e.id = ae."entityId"
    WHERE ae."assetId" = ANY(${assetIds})
      AND e.type IN ('person', 'tag')
  `;
  const persons = new Map<string, string[]>();
  const tags = new Map<string, string[]>();
  for (const row of rows) {
    const map = row.type === "person" ? persons : tags;
    const names = map.get(row.assetId) ?? [];
    names.push(row.name);
    map.set(row.assetId, names);
  }
  return { persons, tags };
}

/** 顔認識で写っている人物の名前 (#396) */
async function getAppearingNames(
  assetIds: string[],
  tx: Parameters<Parameters<typeof withClearance>[1]>[0]
): Promise<Map<string, string[]>> {
  if (assetIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<Array<{ assetId: string; name: string }>>`
    SELECT DISTINCT f."assetId", e."canonicalName" AS name
    FROM "FaceDetection" f
    JOIN "Entity" e ON e.id = CASE WHEN f."status" = 'auto' THEN f."predictedEntityId" ELSE f."confirmedEntityId" END
    WHERE f."assetId" = ANY(${assetIds})
      AND f."status" IN ('auto', 'confirmed', 'rejected')
      AND e.type = 'person'
  `;
  const map = new Map<string, string[]>();
  for (const row of rows) map.set(row.assetId, [...(map.get(row.assetId) ?? []), row.name]);
  return map;
}

/**
 * Fetch a short body preview (message_body / body text) for a list of assets.
 * Used to surface トーク本文 etc. in results that matched by title/entity/date
 * rather than inside the body itself. Prefers message_body over body.
 */
async function getBodyPreviews(
  assetIds: string[],
  tx: Parameters<Parameters<typeof withClearance>[1]>[0],
  maxLen = 240
): Promise<Map<string, string>> {
  if (assetIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<Array<{ assetId: string; content: string }>>`
    SELECT DISTINCT ON (t."assetId") t."assetId", t."content"
    FROM "AssetText" t
    WHERE t."assetId" = ANY(${assetIds})
      AND t."textType" IN ('message_body', 'body')
    ORDER BY t."assetId",
      CASE t."textType" WHEN 'message_body' THEN 0 WHEN 'body' THEN 1 ELSE 2 END
  `;
  const map = new Map<string, string>();
  for (const row of rows) {
    const cleaned = row.content.replace(IMG_TOKEN, "").trim();
    if (!cleaned) continue;
    map.set(row.assetId, cleaned.length > maxLen ? cleaned.slice(0, maxLen) + "…" : cleaned);
  }
  return map;
}
/**
 * キーワード一致した AssetText を 1 アセット 1 行で取り出す。
 *
 * 本文 (message_body / body) を優先し、AI が本文から作った annotation / extracted は
 * 本文に一致が無いときだけ使う。一致位置だけで選ぶと、短い annotation が長い本文に勝ち、
 * 本文の一致が抜粋にも一致数にも出なくなる。
 *
 * ただし生の content に一致がある行を先に見る。正規化列だけで一致した行 (全角半角の違い等) は
 * 一致箇所を切り出せず、ハイライトの無い先頭の抜粋になるので、他に行が無いときだけ使う。
 *
 * 本文の後半の一致も数えるので窓を切らずに全文を返す。対象はページ内の行だけで
 * (画面は 20 件、API は最大 100 件)、全種別で最長 1.5 万字程度 (body の 99% は 5,300 字以下)。
 * 全文はここで止まり、応答に載るのは抜粋だけ。
 * {{IMG:xxx}} は検索の対象外で表示もしないので、一致数や抜粋に混ざらないよう除く。
 */
async function getTextMatches(
  assetIds: string[],
  tx: Parameters<Parameters<typeof withClearance>[1]>[0],
  terms: string[],
  likePatterns: string[],
  normalizedLikePatterns: string[]
): Promise<Map<string, { textType: string; content: string }>> {
  if (assetIds.length === 0 || terms.length === 0) return new Map();

  const positionExpression = Prisma.sql`LEAST(${Prisma.join(
    terms.map(
      (t) => Prisma.sql`COALESCE(NULLIF(position(lower(${t}) in lower(t."content")), 0), 999999)`
    ),
    ", "
  )})`;

  // assetId に ::text を付けると AssetText_assetId_idx が使えなくなるので付けない。
  // 本文の条件は列を式で包んで PGroonga 索引を使わせない。ページ内の行から
  // 一致箇所を切り出すだけの後処理で、本文側の索引に載せると 7 万行を走らせる
  // 計画に倒れうるため、必ず assetId で駆動させる。
  const rows = await tx.$queryRaw<Array<{ assetId: string; textType: string; content: string }>>`
    SELECT DISTINCT ON (t."assetId")
      t."assetId", t."textType", t."content"
    FROM "AssetText" t
    WHERE t."assetId" = ANY(${assetIds})
      AND (${Prisma.join(
        likePatterns.flatMap((pat, i) => [
          Prisma.sql`(t."content" || '') ILIKE ${pat}`,
          Prisma.sql`(t."normalizedContent" || '') ILIKE ${normalizedLikePatterns[i]}`,
        ]),
        " OR "
      )})
    ORDER BY t."assetId",
      CASE WHEN ${positionExpression} = 999999 THEN 1 ELSE 0 END,
      CASE
        WHEN t."textType" = 'message_body' THEN 0
        WHEN t."textType" = 'body' THEN 1
        WHEN t."textType" IN ('extracted', 'annotation') THEN 3
        ELSE 2
      END,
      ${positionExpression},
      t."id"
  `;

  const map = new Map<string, { textType: string; content: string }>();
  for (const row of rows) {
    map.set(row.assetId, { textType: row.textType, content: row.content.replace(IMG_TOKEN, "") });
  }
  return map;
}

/** キーワードに一致したタグ/人物名を、1アセット1件だけ取り出す */
async function getMatchingEntityNames(
  assetIds: string[],
  tx: Parameters<Parameters<typeof withClearance>[1]>[0],
  likePatterns: string[],
  normalizedLikePatterns: string[]
): Promise<Map<string, string>> {
  if (assetIds.length === 0 || likePatterns.length === 0) return new Map();

  const rows = await tx.$queryRaw<Array<{ assetId: string; name: string }>>`
    SELECT DISTINCT ON (ae."assetId") ae."assetId", e."canonicalName" as name
    FROM "AssetEntity" ae
    JOIN "Entity" e ON e."id" = ae."entityId"
    WHERE ae."assetId" = ANY(${assetIds})
      -- 種別を person / tag に限る。Entity の RLS は素通しなので、place を含めると
      -- 上位機密の聖地名が「タグ/人物: …」のスニペットとして部分一致だけで出てしまう
      -- (getEntityNames 側は元から同じ絞りを入れている)
      AND e.type IN ('person', 'tag')
      AND (${Prisma.join(
        likePatterns.flatMap((pat, i) => [
          Prisma.sql`e."canonicalName" ILIKE ${pat}`,
          Prisma.sql`e."normalizedName" ILIKE ${normalizedLikePatterns[i]}`,
        ]),
        " OR "
      )})
    ORDER BY ae."assetId", length(e."canonicalName")
  `;

  const map = new Map<string, string>();
  for (const row of rows) map.set(row.assetId, row.name);
  return map;
}

/**
 * URL がそのまま貼られたときの照合候補。URL でなければ空配列。
 *
 * 共有 URL には ?ima=0000 のような追跡パラメータが付くので、クエリと
 * フラグメントを落として比較する。ILIKE ではなく完全一致で引くのは、
 * RLS 下でも leakproof な `=` なら遅くならないため (ILIKE 606ms → = 121ms)。
 */
export function urlMatchCandidates(q: string): string[] {
  const trimmed = q.trim();
  if (!/^https?:\/\//i.test(trimmed)) return [];

  let normalized = trimmed;
  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";
    parsed.search = "";
    normalized = parsed.toString();
  } catch {
    // パースできなければ入力のまま使う
  }
  const withoutTrailingSlash = normalized.replace(/\/+$/, "");
  return [...new Set([trimmed, normalized, withoutTrailingSlash, `${withoutTrailingSlash}/`])];
}

/**
 * 検索語の分割。"/" 区切りで OR 検索するが、URL は "/" を含むので分割しない。
 * ハイライト表示と条件生成で同じ結果を使う必要がある。
 */
export function splitQueryTerms(q: string): string[] {
  const trimmed = q.trim();
  if (!trimmed) return [];
  if (urlMatchCandidates(trimmed).length > 0) return [trimmed];
  return trimmed.split("/").map((t) => t.trim()).filter(Boolean);
}

/** 広い検索でも DB を占め続けないよう、一致するものを探す問い合わせを打ち切る時間 (withClearance の上限と同じ) */
const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;

interface AssetRow {
  id: string;
  title: string;
  description: string;
  kind: AssetKind;
  status: AssetStatus;
  thumbnailUrl: string | null;
  storageUrl: string | null;
  storageProvider: string | null;
  storageKey: string | null;
  messageBodyPreview: string | null;
  createdAt: Date;
  canonicalDate: Date | null;
}

/**
 * 素材の日付 (canonicalDate、無ければ createdAt) が期間に入る条件。
 * `::timestamp` を外さない。Prisma は Date を timestamptz で送り、列 (timestamp) との比較が leakproof でなくなるので、RLS の下では索引が使われず全部読む
 * `COALESCE(...)` で比べると canonicalDate / createdAt の索引が使えず Asset を全部読むので、2 つに分けて書く
 */
export function dateRangeCondition(from?: Date, to?: Date): Prisma.Sql {
  const within = (column: Prisma.Sql) =>
    Prisma.join(
      [
        ...(from ? [Prisma.sql`${column} >= ${jstDayStart(from)}::timestamp`] : []),
        ...(to ? [Prisma.sql`${column} < ${jstDayEndExclusive(to)}::timestamp`] : []),
      ],
      " AND "
    );
  return Prisma.sql`((${within(Prisma.sql`a."canonicalDate"`)}) OR (a."canonicalDate" IS NULL AND ${within(Prisma.sql`a."createdAt"`)}))`;
}

/**
 * 一致するものを探して数える問い合わせは RLS を通さず (`prismaInternal`)、区分を SQL で明示して絞る。
 * RLS 越しだと、区分の判定が行ごとに走るうえ件数の見積もりが 1/3 ずつに外れ、数万件の一致を 1 件ずつ引く計画になる
 * (画像・動画を五期生で絞ると本番で 13〜108 秒かかり、15 秒の上限で画面ごと落ちていた。明示すると 0.1 秒ほど)。
 * 画面に出す中身 (題名・本文・人物・タグ) は、見つけた 20 件の ID で `withClearance` の中から引き直す。
 *
 * `statementTimeoutMs` を渡すと、一致するものを探す問い合わせをその時間で打ち切り、SearchTooBroadError にする。
 * 自動で何度も探す呼び手 (ふぃたん) が、「ブログ」のような広い語で DB を長く占めないため
 */
export async function search(query: SearchQuery, clearance: string, opts: { statementTimeoutMs?: number } = {}): Promise<SearchResult> {
  const { q, target = "all", page = 1, perPage = 20 } = query;
  const offset = (page - 1) * perPage;
  // 知らないクリアランスには何も見せない (RLS の fail-closed と同じ。`IN ()` は構文エラーになるので先に返す)
  if (accessibleClassifications(clearance as ClearanceLevel).length === 0) return { items: [], total: 0, page, perPage };

  // URL は "/" を含むので、OR 分割せず1語として扱う
  const urlCandidates = urlMatchCandidates(q);
  const isUrlQuery = urlCandidates.length > 0;

  // "/" 区切りで OR 検索。
  // 正規化後に空になる語 (例: "{{IMG:abc}}" は normalizeText が空にする) は落とす。
  // 残すと `&@ ''` になり全件に一致してしまう。
  const rawTerms = q.trim().length > 0 ? splitQueryTerms(q) : [];
  const terms = rawTerms.filter((t) => normalizeText(t).length > 0);
  const normalizedTerms = terms.map((t) => normalizeText(t));
  const likePatterns = terms.map((t) => `%${t}%`);
  const normalizedLikePatterns = normalizedTerms.map((t) => `%${t}%`);

  // 語が 1 つも残らなければキーワード検索は成立しない。
  // ここで倒しておかないと Prisma.join([]) が例外を投げて 500 になる ("/" だけの入力など)。
  const hasKeyword = terms.length > 0;

  const assetWhereConditions: Prisma.Sql[] = [];

  // 区分の絞り込みはここではなく、ID を返す SELECT (matchSql) に必ず掛ける
  const kinds = [...new Set([...(query.kind ? [query.kind] : []), ...(query.kinds ?? [])])];
  if (kinds.length > 0) {
    assetWhereConditions.push(
      Prisma.sql`a."kind" IN (${Prisma.join(kinds.map((k) => Prisma.sql`${k}::"AssetKind"`))})`
    );
  }
  if (query.titleIncludes?.trim()) assetWhereConditions.push(Prisma.sql`a."title" &@ ${query.titleIncludes.trim()}`);
  if (query.status) assetWhereConditions.push(Prisma.sql`a."status" = ${query.status}::"AssetStatus"`);
  if (query.trustLevel) assetWhereConditions.push(Prisma.sql`a."trustLevel" = ${query.trustLevel}::"TrustLevel"`);
  if (query.sourceType) assetWhereConditions.push(Prisma.sql`a."sourceType" = ${query.sourceType}::"SourceType"`);
  // dateFrom / dateTo は「YYYY-MM-DD を UTC 00:00 で解釈した Date」で渡ってくるので、
  // JST の暦日境界に直してから比較する (そのまま比べると JST 0〜9 時が隣の日に落ちる)
  if (query.dateFrom || query.dateTo) assetWhereConditions.push(dateRangeCondition(query.dateFrom, query.dateTo));

  if (query.ninaAppearance) {
    const linked = Prisma.sql`EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a."id" AND ae."entityId" = ${NINA_ENTITY_ID})`;
    assetWhereConditions.push(
      // ninaAbsent を優先する (`ninaAppearanceOf` と同じ。本人の投稿でも写っていなければ立つ)
      query.ninaAppearance === "appears"
        ? Prisma.sql`NOT a."ninaAbsent" AND ${linked}`
        : query.ninaAppearance === "absent"
          ? Prisma.sql`a."ninaAbsent"`
          : Prisma.sql`NOT a."ninaAbsent" AND NOT ${linked}`
    );
  }

  const baseFilter = assetWhereConditions.length > 0
    ? Prisma.sql`AND ${Prisma.join(assetWhereConditions, " AND ")}`
    : Prisma.empty;

  // Entity の RLS は素通しで、AssetEntity の RLS は親 Asset しか見ないので、Entity を一致条件に
  // 使うと上位機密の聖地から紐づくアセットが引ける。見える区分の聖地だけに絞る
  // (entityClearanceWhere と同じ結果になる。#345)
  const visibleEntity = Prisma.sql`(e."type" <> 'place' OR EXISTS (SELECT 1 FROM "Place" p WHERE p."entityId" = e."id" AND ${classificationFilterSql(clearance, "p")}))`;

  // Entity filter as subquery.
  // 既定は OR（いずれかのタグ/人物を含む）。entityMatch: "all" で AND になる。
  const allEntityIds = [
    ...(query.entityId ? [query.entityId] : []),
    ...(query.entityIds ?? []),
  ];
  const entityFilter = allEntityIds.length === 0
    ? Prisma.empty
    : query.entityMatch === "all"
      ? Prisma.sql`${Prisma.join(
          allEntityIds.map(
            (eid) =>
              Prisma.sql`AND EXISTS (
                SELECT 1 FROM "AssetEntity" ae
                JOIN "Entity" e ON e."id" = ae."entityId"
                WHERE ae."assetId" = a."id" AND ae."entityId" = ${eid} AND ${visibleEntity}
              )`
          ),
          " "
        )}`
      : Prisma.sql`AND EXISTS (
          SELECT 1 FROM "AssetEntity" ae
          JOIN "Entity" e ON e."id" = ae."entityId"
          WHERE ae."assetId" = a."id"
          AND ae."entityId" IN (${Prisma.join(allEntityIds)})
          AND ${visibleEntity}
        )`;

  // Author filter: any of the given entities linked with roleLabel='author' (OR within group)
  const authorIds = query.authorIds ?? [];
  const authorFilter = authorIds.length > 0
    ? Prisma.sql`AND EXISTS (
        SELECT 1 FROM "AssetEntity" ae
        JOIN "Entity" e ON e."id" = ae."entityId"
        WHERE ae."assetId" = a."id"
        AND ae."roleLabel" = 'author'
        AND ae."entityId" IN (${Prisma.join(authorIds)})
        AND ${visibleEntity}
      )`
    : Prisma.empty;

  // 顔認識で写っている人物 (#396)。人物ごとに EXISTS を重ねる (すべてが同じアセットに写っている)
  const appearingIds = query.appearingIds ?? [];
  const appearingFilter = appearingIds.length > 0
    ? Prisma.sql`${Prisma.join(
        appearingIds.map(
          (eid) => Prisma.sql`AND EXISTS (
            SELECT 1 FROM "FaceDetection" f WHERE f."assetId" = a."id" AND ${faceOf(Prisma.sql`${eid}`)}
          )`
        ),
        " "
      )}`
    : Prisma.empty;

  // キーワードなし＋フィルタもなし → 空結果
  const hasFilters =
    assetWhereConditions.length > 0 || allEntityIds.length > 0 || authorIds.length > 0 || appearingIds.length > 0;
  if (!hasKeyword && !hasFilters) {
    return { items: [], total: 0, page, perPage };
  }

  // 一致条件はソースごとに分けて UNION する。
  // OR でまとめてしまうとインデックスが使えず Asset 全件走査になる
  // (計測: 84,966行の Seq Scan で 920ms → ソース別 UNION で 205ms)。
  //
  // 一致判定は PGroonga の &@ を使う。ILIKE (texticlike) は leakproof ではなく、
  // RLS が有効なテーブルでは RLS ポリシーより先に評価できないため索引が効かない。
  // &@ (pgroonga_match_text) は leakproof なので RLS を保ったまま索引が使える
  // (app_runtime / clearance=restricted で Asset.title「にぃたん」449ms → 5.9ms)。
  const matchAny = (column: Prisma.Sql, words: string[]) =>
    Prisma.sql`(${Prisma.join(words.map((w) => Prisma.sql`${column} &@ ${w}`), " OR ")})`;

  /**
   * 素の列と正規化列の両方に対する一致条件。Entity 用に ILIKE のまま残している。
   * Entity は 441 行しかなく、このブランチは RLS 下でも 3.0ms で終わるため
   * PGroonga 索引を張る必要がない (pg_trgm 索引もそのまま使える)。
   */
  const plainOrNormalized = (plain: Prisma.Sql, normalized: Prisma.Sql) =>
    Prisma.sql`(${Prisma.join(
      likePatterns.flatMap((pat, i) => [
        Prisma.sql`${plain} ILIKE ${pat}`,
        Prisma.sql`${normalized} ILIKE ${normalizedLikePatterns[i]}`,
      ]),
      " OR "
    )})`;

  // target=texts は本文のみ、target=assets は本文を除く
  const searchAssetFields = target === "all" || target === "assets";
  const searchTextContent = target === "all" || target === "texts";

  const assetFilters = Prisma.sql`${baseFilter} ${entityFilter} ${authorFilter} ${appearingFilter}`;
  // Asset 側の絞り込みが無いなら、AssetText / AssetEntity から引くブランチで
  // Asset を JOIN する必要がない。ここでは見えない区分の ID も混ざるので、matchSql の区分の絞り込みを
  // 件数 (count) と LIMIT より前に必ず掛ける (RLS は通っていない)。
  // 無駄な JOIN を外すと素のキーワード検索が 1810ms → 1354ms になる。
  const hasAssetFilters =
    assetWhereConditions.length > 0 || allEntityIds.length > 0 || authorIds.length > 0 || appearingIds.length > 0;
  const joinAssetForFilters = hasAssetFilters
    ? Prisma.sql`JOIN "Asset" a ON a."id" = ae."assetId"`
    : Prisma.empty;
  const joinAssetForTextFilters = hasAssetFilters
    ? Prisma.sql`JOIN "Asset" a ON a."id" = t."assetId"`
    : Prisma.empty;
  const filtersIfJoined = hasAssetFilters ? assetFilters : Prisma.empty;

  /** 一致元ごとの候補。rank は旧実装のスコアを踏襲 (タイトル3 / 説明・タグ2 / それ以外1)。 */
  const branches: Prisma.Sql[] = [];
  if (isUrlQuery) {
    // URL を貼った場合は「そのURLのアセットを引く」用途なので、本文などの
    // 部分一致は当てずに URL 列だけを見る。完全一致なので RLS 下でも速い。
    branches.push(Prisma.sql`
      SELECT s."assetId" AS id, 3 AS rank
      FROM "SourceRecord" s
      JOIN "Asset" a ON a."id" = s."assetId"
      WHERE s."url" = ANY(${urlCandidates}) ${assetFilters}`);
    branches.push(Prisma.sql`
      SELECT a."id", 3 AS rank FROM "Asset" a
      WHERE a."storageUrl" = ANY(${urlCandidates}) ${assetFilters}`);
    branches.push(Prisma.sql`
      SELECT a."id", 3 AS rank FROM "Asset" a
      WHERE a."discordMessageUrl" = ANY(${urlCandidates}) ${assetFilters}`);
  } else if (hasKeyword) {
    if (searchAssetFields) {
      branches.push(Prisma.sql`
        SELECT a."id", 3 AS rank FROM "Asset" a
        WHERE ${matchAny(Prisma.sql`a."title"`, terms)} ${assetFilters}`);
      branches.push(Prisma.sql`
        SELECT a."id", 2 AS rank FROM "Asset" a
        WHERE ${matchAny(Prisma.sql`a."description"`, terms)} ${assetFilters}`);
      // COALESCE で包むとインデックスが使えなくなるので、NULL はそのまま外れさせる
      branches.push(Prisma.sql`
        SELECT a."id", 1 AS rank FROM "Asset" a
        WHERE ${matchAny(Prisma.sql`a."messageBodyPreview"`, terms)} ${assetFilters}`);
      branches.push(Prisma.sql`
        SELECT ae."assetId" AS id, 2 AS rank
        FROM "AssetEntity" ae
        JOIN "Entity" e ON e."id" = ae."entityId"
        ${joinAssetForFilters}
        WHERE ${plainOrNormalized(Prisma.sql`e."canonicalName"`, Prisma.sql`e."normalizedName"`)}
          AND ${visibleEntity} ${filtersIfJoined}`);
    }
    if (searchTextContent) {
      // 本文は normalizedContent だけを見る。normalizeText() が {{IMG:xxx}} の除去と
      // 空白圧縮までしているので素の content より取りこぼしが少なく、両方を OR で
      // 見ていたときの 9.6s が 2.0s になる (RLS 下・PGroonga 導入前の計測)。
      branches.push(Prisma.sql`
        SELECT t."assetId" AS id, 1 AS rank
        FROM "AssetText" t
        ${joinAssetForTextFilters}
        WHERE ${matchAny(Prisma.sql`t."normalizedContent"`, normalizedTerms)} ${filtersIfJoined}`);
    }
  }

  // 以前は「タイトル等」「タグ名」「本文」を別々のクエリで LIMIT していたため、
  // マージ時に溢れた一致がどのページにも現れなかった。候補を1つに束ねて
  // count(*) OVER () で総数も同時に取る。
  //
  // count(*) OVER () は窓の全行を実体化するので、ここでは id だけを返す。
  // description や messageBodyPreview まで載せると 1 文字クエリ (「の」= 70,156 件) で
  // tuplestore が膨れ、13.0s かかっていた。表示用の列は 1 ページ分に絞ってから引く。
  const newestFirst = Prisma.sql`COALESCE(a."canonicalDate", a."createdAt") DESC, a."id" ASC`;
  const matchSql = isUrlQuery || hasKeyword
    ? Prisma.sql`
      WITH matched AS (
        ${Prisma.join(branches, " UNION ALL ")}
      ), ranked AS (
        SELECT id, max(rank) AS rank FROM matched GROUP BY id
      )
      SELECT a."id", count(*) OVER () AS total_count
      FROM ranked r
      JOIN "Asset" a ON a."id" = r."id"
      WHERE ${classificationFilterSql(clearance)}
      ORDER BY r."rank" DESC, ${newestFirst}
      LIMIT ${perPage} OFFSET ${offset}`
    // 絞り込みだけなら一致元は Asset の 1 つで重複も無い。上の形にすると、一致した数万件を束ねてから
    // Asset を主キーでもう 1 度ずつ引くので、読むページが 10 倍になる
    : Prisma.sql`
      SELECT a."id", count(*) OVER () AS total_count
      FROM "Asset" a
      WHERE ${classificationFilterSql(clearance)} ${assetFilters}
      ORDER BY ${newestFirst}
      LIMIT ${perPage} OFFSET ${offset}`;

  const { statementTimeoutMs } = opts;
  const [, matches] = await logIfSlow(() => prismaInternal.$transaction([
    prismaInternal.$executeRaw`SELECT set_config('statement_timeout', ${String(statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS)}, true)`,
    prismaInternal.$queryRaw<Array<{ id: string; total_count: bigint }>>(matchSql),
  ])).catch((e: unknown) => {
    throw statementTimeoutMs && isStatementTimeout(e) ? new SearchTooBroadError() : e;
  });

  const total = matches.length > 0 ? Number(matches[0].total_count) : 0;

  if (matches.length === 0) {
    return { items: [], total, page, perPage };
  }

  // 一致判定は SQL 側 (PGroonga + NormalizerNFKC130) と同じ土俵に揃える。
  // 生の文字列比較のままだと、NFKC で畳んで拾えた行 (「日向坂46」→「日向坂４６」、
  // 「！」→「!」) が「一致元不明」に落ち、ハイライトも一致件数も付かないまま出る。
  const matchesAny = (text: string | null) =>
    hasKeyword &&
    !!text &&
    (() => {
      const normalized = normalizeText(text);
      return normalizedTerms.some((t) => normalized.includes(t));
    })();

  const assetIds = matches.map((m) => m.id);

  const { rows, persons, tags, appearing, textMatches, entityNameHits, bodyPreviews } = await withClearance(
    clearance,
    async (tx) => {
      const found: AssetRow[] = await tx.asset.findMany({
        where: { id: { in: assetIds } },
        select: {
          id: true, title: true, description: true, kind: true, status: true, thumbnailUrl: true, storageUrl: true,
          storageProvider: true, storageKey: true, messageBodyPreview: true, createdAt: true, canonicalDate: true,
        },
      });
      const byId = new Map(found.map((row) => [row.id, row]));
      // 探した直後に消えた・区分が上がったものは落ちる
      const rows = assetIds.flatMap((id) => byId.get(id) ?? []);
      // アセット行だけで一致箇所が分かるものと、本文/タグを引き当てる必要があるものを分ける。
      // messageBodyPreview は本文の先頭の切り詰めなので、一致しても本文全体を引いて数える
      const lookupIds = rows
        .filter((row) => hasKeyword && !(searchAssetFields && (matchesAny(row.title) || matchesAny(row.description))))
        .map((row) => row.id);

      const [names, appearingNames, texts, entityHits] = await Promise.all([
        getEntityNames(assetIds, tx),
        getAppearingNames(assetIds, tx),
        searchTextContent
          ? getTextMatches(lookupIds, tx, terms, likePatterns, normalizedLikePatterns)
          : Promise.resolve(new Map<string, { textType: string; content: string }>()),
        searchAssetFields
          ? getMatchingEntityNames(lookupIds, tx, likePatterns, normalizedLikePatterns)
          : Promise.resolve(new Map<string, string>()),
      ]);
      // 本文が一致源でないものには、トーク本文などのプレビューを別途付ける
      const previewIds = rows
        .filter((row) => !texts.has(row.id))
        .map((row) => row.id);
      const previews = await getBodyPreviews(previewIds, tx);
      return {
        rows,
        persons: names.persons,
        tags: names.tags,
        appearing: appearingNames,
        textMatches: texts,
        entityNameHits: entityHits,
        bodyPreviews: previews,
      };
    }
  );

  const items: SearchResultItem[] = rows.map((row) => {
    const titleHit = searchAssetFields && matchesAny(row.title);
    const descHit = searchAssetFields && matchesAny(row.description);
    const previewHit = searchAssetFields && matchesAny(row.messageBodyPreview);
    const textHit = textMatches.get(row.id);
    const entityHit = entityNameHits.get(row.id);

    let type: "asset" | "text" = "asset";
    let matchField = "title";
    let matchText = row.title;
    let score = 0;
    let snippets: string[];
    let matchCount = 0;

    if (!hasKeyword) {
      snippets = [row.title];
    } else if (isUrlQuery) {
      matchField = "sourceUrl";
      score = 3;
      snippets = [q.trim()];
      matchCount = 1;
    } else if (titleHit) {
      matchField = "title";
      score = 3;
      ({ snippets, matchCount } = buildSnippets(row.title, terms));
    } else if (descHit) {
      matchField = "description";
      matchText = row.description;
      score = 2;
      ({ snippets, matchCount } = buildSnippets(row.description, terms));
    } else if (textHit) {
      type = "text";
      matchField = textHit.textType;
      score = 1;
      ({ snippets, matchCount } = buildSnippets(textHit.content, terms));
    } else if (previewHit) {
      matchField = "messageBodyPreview";
      matchText = row.messageBodyPreview ?? "";
      score = 1;
      ({ snippets, matchCount } = buildSnippets(matchText, terms));
    } else if (entityHit) {
      matchField = "entity";
      score = 2;
      snippets = [`タグ/人物: ${entityHit}`];
      matchCount = 1;
    } else {
      snippets = [row.title];
    }

    return {
      type,
      assetId: row.id,
      assetTitle: row.title || "(無題)",
      assetKind: row.kind,
      assetStatus: row.status,
      thumbnailUrl: resolveImageUrl(row.thumbnailUrl, row.storageProvider, row.storageKey, row.kind),
      storageUrl: row.storageUrl,
      snippets,
      matchCount,
      matchField,
      bodyPreview: type === "text" ? null : bodyPreviews.get(row.id) ?? null,
      score,
      createdAt: row.createdAt,
      canonicalDate: row.canonicalDate,
      personNames: persons.get(row.id) ?? [],
      tagNames: tags.get(row.id) ?? [],
      appearingNames: appearing.get(row.id) ?? [],
    };
  });

  return { items, total, page, perPage };
}
