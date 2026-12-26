/**
 * 素材の一覧に出す中身を引く (`src/lib/material/preview.ts` の形で返す)。
 *
 * - **呼び出し側の `withSession` / `withClearance` の中で動かす。** 見えない素材の文は RLS で落ちる
 *   (AssetText・VideoCaption は親 Asset の区分に従う)。素の `prisma` では 0 行になる
 * - **長い本文・字幕は DB の側で切る。** 素材の数によらず問い合わせは 1 本。全文は開いたときに `loadMaterialTexts` で読む
 */
import { Prisma } from "@prisma/client";
import { withClearance, type TransactionClient } from "@/lib/db";
import { materialRef, orderTexts, originalImageUrl, tweetIdOf, type MaterialCard, type PreviewText, type PreviewTextType, type TweetPreview } from "@/lib/material/preview";
import { getR2PublicUrl } from "@/lib/r2";
import { stripImagePlaceholders } from "@/lib/utils";

/** トークの文は一覧でほぼ全文を読めるように長め、ほかは書き出しだけ (文字数) */
const TALK_CHARS = 600;
const HEAD_CHARS = 240;
/** 開いたときに返す長さの上限。超える分 (長い番組の字幕など) はアセットの画面で読む */
export const FULL_TEXT_CHARS = 20_000;

const ASSET_TEXT_TYPES = ["message_body", "body", "description", "ocr", "extracted", "transcript"];

type Row = { assetId: string; type: PreviewTextType; text: string; more: boolean };

/** `max` 文字まで (切ったら `more`)。ブログの画像の位置印 `{{IMG:…}}` を落としてから数える */
function textRows(assetIds: string[], max: { talk: number; head: number }): Prisma.Sql {
  const ids = Prisma.join(assetIds);
  return Prisma.sql`
    SELECT s."assetId", s.type, left(s.body, s.max) AS text, (s.cut OR char_length(s.body) > s.max) AS more
    FROM (
      SELECT r."assetId", r.type, r.max, r.at, r.id, char_length(r.content) > r.max * 3 AS cut,
        btrim(regexp_replace(left(r.content, r.max * 3), '\\{\\{IMG:[^}]*(\\}\\}|\\}?$)', '', 'g'), E' \\n\\r\\t　') AS body
      FROM (
        SELECT t."assetId", t."textType"::text AS type, t.content, t."createdAt" AS at, t.id,
          CASE WHEN t."textType" = 'message_body' THEN ${max.talk}::int ELSE ${max.head}::int END AS max
        FROM "AssetText" t
        WHERE t."assetId" IN (${ids}) AND t."textType"::text IN (${Prisma.join(ASSET_TEXT_TYPES)})
        UNION ALL
        SELECT a.id, 'asset_description', a.description, a."createdAt", a.id, ${max.head}::int
        FROM "Asset" a WHERE a.id IN (${ids}) AND a.description <> ''
        UNION ALL
        SELECT c."assetId", 'caption', c.text, c."createdAt", c.id, ${max.head}::int
        FROM "VideoCaption" c WHERE c."assetId" IN (${ids}) AND c.error IS NULL AND c.text <> ''
      ) r
    ) s
    WHERE s.body <> '' OR s.cut
    ORDER BY s."assetId", s.at, s.id`;
}

/** アセットごとの文の書き出し。文の無いアセットはキーが無い */
export async function loadPreviewTexts(tx: TransactionClient, assetIds: string[]): Promise<Map<string, PreviewText[]>> {
  const ids = [...new Set(assetIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx.$queryRaw<Row[]>(textRows(ids, { talk: TALK_CHARS, head: HEAD_CHARS }));
  return groupRows(rows);
}

function groupRows(rows: Row[]): Map<string, PreviewText[]> {
  const byAsset = new Map<string, PreviewText[]>();
  for (const { assetId, ...text } of rows) byAsset.set(assetId, [...(byAsset.get(assetId) ?? []), text]);
  for (const [id, texts] of byAsset) byAsset.set(id, orderTexts(texts));
  return byAsset;
}

/** 時刻を指した動画に、その時刻の字幕を付ける幅 (秒) */
const LINE_BEFORE = 3;
const LINE_AFTER = 12;

/**
 * カードの中身をまとめて引く (検索・クリップ・候補・ふぃたんの一覧)。キーは `materialRef`。
 * 見えないアセットはキーが無い
 */
export async function loadMaterialCards(tx: TransactionClient, refs: { id: string; sec?: number | null }[]): Promise<Map<string, MaterialCard>> {
  const ids = [...new Set(refs.map((r) => r.id))];
  if (ids.length === 0) return new Map();
  const assets = await tx.asset.findMany({
    where: { id: { in: ids } },
    select: { id: true, kind: true, thumbnailUrl: true, storageProvider: true, storageKey: true, storageUrl: true },
  });
  const texts = await loadPreviewTexts(tx, assets.map((a) => a.id));
  const lines = await loadCaptionLines(tx, refs);
  const byId = new Map(assets.map((a) => [a.id, a]));
  return new Map(
    refs.flatMap((r): [string, MaterialCard][] => {
      const a = byId.get(r.id);
      if (!a) return [];
      const own = texts.get(a.id) ?? [];
      const ref = materialRef(r.id, r.sec);
      const line = lines.get(ref);
      return [[ref, {
        preview: { talk: own.some((t) => t.type === "message_body"), texts: own },
        thumbnailUrl: a.thumbnailUrl,
        fullImageUrl: originalImageUrl(a),
        ...(line ? { line } : {}),
      }]];
    })
  );
}

/** 動画のその時刻の前後の字幕。字幕は長いので、要る行だけを DB の側で選ぶ */
async function loadCaptionLines(tx: TransactionClient, refs: { id: string; sec?: number | null }[]): Promise<Map<string, string>> {
  const at = refs.flatMap((r) => (r.sec == null ? [] : [{ id: r.id, sec: r.sec }]));
  if (at.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ assetId: string; sec: number; line: string }[]>`
    SELECT c."assetId", w.sec, string_agg(seg->>'t', E'\n' ORDER BY (seg->>'s')::float) AS line
    FROM (VALUES ${Prisma.join(at.map((r) => Prisma.sql`(${r.id}::text, ${r.sec}::int)`))}) AS w(id, sec)
    JOIN "VideoCaption" c ON c."assetId" = w.id AND c.error IS NULL
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.segments::jsonb) = 'array' THEN c.segments::jsonb ELSE '[]'::jsonb END) seg
    WHERE (seg->>'e')::float > w.sec - ${LINE_BEFORE}::int AND (seg->>'s')::float < w.sec + ${LINE_AFTER}::int
    GROUP BY c."assetId", w.sec`;
  return new Map(rows.map((r) => [materialRef(r.assetId, r.sec), r.line]));
}

/** 1 つの素材の文を全部 (「続きを読む」を押したとき)。見えなければ空 */
export async function loadMaterialTexts(clearance: string, assetId: string): Promise<PreviewText[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.$queryRaw<Row[]>(textRows([assetId], { talk: FULL_TEXT_CHARS, head: FULL_TEXT_CHARS }))
  );
  return groupRows(rows).get(assetId) ?? [];
}

/** 企画に貼った X の URL のうち、レポとして集めてあるポストの文と写真 (`ポストの ID → 中身`) */
export async function loadTweetPreviews(tx: TransactionClient, urls: string[]): Promise<Map<string, TweetPreview>> {
  const ids = [...new Set(urls.flatMap((u) => tweetIdOf(u) ?? []))];
  if (ids.length === 0) return new Map();
  const rows = await tx.repoTweet.findMany({
    where: { tweetId: { in: ids } },
    // 同じポストが複数の収集にあれば、新しい収集のもの (Map は後の行が勝つ)
    orderBy: { createdAt: "asc" },
    select: {
      tweetId: true, url: true, authorName: true, authorUsername: true, text: true, tweetedAt: true,
      media: { select: { imageKey: true, remoteUrl: true } },
    },
  });
  return new Map(
    rows.map((t) => [
      t.tweetId,
      {
        url: t.url,
        author: t.authorName || t.authorUsername,
        text: stripImagePlaceholders(t.text),
        tweetedAt: t.tweetedAt?.toISOString() ?? null,
        images: t.media.flatMap((m) => (m.imageKey ? getR2PublicUrl(m.imageKey) : m.remoteUrl) ?? []),
      },
    ])
  );
}
