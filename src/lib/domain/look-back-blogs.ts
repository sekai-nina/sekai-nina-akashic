/**
 * 見返す画面のブログ (docs/look-back-design.md)。一覧は題と印だけ、本文は 1 本ずつ引く。
 *
 * どのブログかは `prismaInternal` + 機密の条件で引く (RLS 越しに人物と URL で探すと、素材 1 件ずつに出どころを
 * 読みに行って数秒かかる)。題と日付もそのまま使うので、`classificationFilterSql` を外さない。印と本文は RLS を通す。
 */
import { unstable_cache } from "next/cache";
import { Prisma } from "@prisma/client";
import { matchArticleQuotes, type QuotedRange } from "@/lib/articles/asset-references";
import { classificationFilterSql } from "@/lib/classification";
import { textAssetKey } from "@/lib/clip-progress/material-items";
import { prismaInternal, withSession } from "@/lib/db";
import { MENTION_BLOGS, NINA_BLOGS, type BlogRow } from "@/lib/look-back/blogs";
import { AUTHOR_ROLE_LABEL, NINA_ENTITY_ID } from "@/lib/nina";
import { blogChanges, imageIdsOf, type BlogChanges } from "@/lib/look-back/blog-versions";
import type { TextRange } from "@/lib/text-ranges";
import { toJstDateOnly } from "@/lib/utils";
import { listArticleReferencesForAsset } from "./articles";
import { markOf } from "./blog-versions";
import { readDoneViewpoints } from "./clip-viewpoints";
import { IS_CLIP } from "./clips";
import { getNinaTerms } from "./coverage-items";
import { TEXT_CLIP_SELECT, textClip } from "./look-back-pieces";
import { readMarks } from "./reading-marks";

interface Actor { id: string; clearance: string }

/** ブログの URL。部分索引 (`SourceRecord_diary_assetId_idx`) の条件と同じ文字列リテラルで書く */
const IS_BLOG = Prisma.sql`EXISTS (SELECT 1 FROM "SourceRecord" sr WHERE sr."assetId" = a.id AND sr.url LIKE '%/diary/detail/%')`;
const authored = (entityId: Prisma.Sql) => Prisma.sql`SELECT ae."assetId" FROM "AssetEntity" ae WHERE ae."entityId" = ${entityId} AND ae."roleLabel" = ${AUTHOR_ROLE_LABEL}`;

interface BaseRow { id: string; title: string; by: string | null; at: Date | null }

function baseRows(clearance: string, who: string): Promise<BaseRow[]> {
  const visible = classificationFilterSql(clearance);
  const date = Prisma.sql`COALESCE((SELECT min(sr."publishedAt") FROM "SourceRecord" sr WHERE sr."assetId" = a.id AND sr.url LIKE '%/diary/detail/%'), a."canonicalDate") AS at`;
  const by = Prisma.sql`(SELECT e."canonicalName" FROM "AssetEntity" ae JOIN "Entity" e ON e.id = ae."entityId"
    WHERE ae."assetId" = a.id AND ae."roleLabel" = ${AUTHOR_ROLE_LABEL} AND e.type = 'person' LIMIT 1) AS by`;
  if (who === MENTION_BLOGS) {
    return prismaInternal.$queryRaw<BaseRow[]>`
      WITH hit AS MATERIALIZED (SELECT id FROM "Asset" WHERE "mentionsNina"), mine AS MATERIALIZED (${authored(Prisma.sql`${NINA_ENTITY_ID}`)})
      SELECT a.id, a.title, ${by}, ${date} FROM hit JOIN "Asset" a ON a.id = hit.id
      WHERE a.kind = 'text' AND ${visible} AND ${IS_BLOG} AND a.id NOT IN (SELECT "assetId" FROM mine)`;
  }
  const entityId = who === NINA_BLOGS ? NINA_ENTITY_ID : who;
  return prismaInternal.$queryRaw<BaseRow[]>`
    WITH mine AS MATERIALIZED (${authored(Prisma.sql`${entityId}`)})
    SELECT a.id, a.title, ${by}, ${date} FROM mine JOIN "Asset" a ON a.id = mine."assetId"
    WHERE a.kind = 'text' AND ${visible} AND ${IS_BLOG}`;
}

/** その人のブログの番号。古い順。数えるだけの所で使う */
export async function listBlogIds(clearance: string, who: string): Promise<string[]> {
  const rows = (await baseRows(clearance, who)).map((b) => ({ id: b.id, date: toJstDateOnly(b.at) ?? "" }));
  return rows.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : 1)).map((r) => r.id);
}

/** その人のブログ全部と、自分の「読んだ」・みんなの印。本文は入れない */
export async function listBlogRows(user: Actor, who: string): Promise<BlogRow[]> {
  const base = await baseRows(user.clearance, who);
  const ids = base.map((b) => b.id);
  if (ids.length === 0) return [];
  const { read, clips, quoted, done } = await withSession(user, async (tx) => ({
    read: await readMarks(tx, user.id, "blog", ids),
    clips: await tx.dossierItem.groupBy({
      by: ["assetId"],
      where: { assetId: { in: ids }, ...IS_CLIP },
      _count: { _all: true },
      _min: { createdAt: true },
    }),
    quoted: await tx.articleSource.findMany({ where: { assetId: { in: ids }, status: "applied" }, select: { assetId: true }, distinct: ["assetId"] }),
    done: await readDoneViewpoints(tx, "blog", ids.map(textAssetKey)),
  }));
  const clipOf = new Map(clips.map((c) => [c.assetId, c]));
  const inArticle = new Set(quoted.map((q) => q.assetId));
  return base.map((b) => ({
    id: b.id,
    title: b.title.trim() || "(無題)",
    by: b.by ?? "",
    date: toJstDateOnly(b.at),
    clips: clipOf.get(b.id)?._count._all ?? 0,
    clippedAt: clipOf.get(b.id)?._min.createdAt?.toISOString() ?? null,
    quoted: inArticle.has(b.id),
    readAt: read.get(b.id)?.readAt ?? null,
    position: read.get(b.id)?.position ?? 0,
    done: done.get(textAssetKey(b.id)) ?? {},
  }));
}

export interface BlogWriter { id: string; name: string; count: number }
export interface BlogWriters { nina: number; mention: number; members: BlogWriter[] }

/** だれのブログが何本あるか。人の選択肢に出すだけなので 1 時間覚える */
export function listBlogWriters(clearance: string): Promise<BlogWriters> {
  return unstable_cache(
    async () => {
      const visible = classificationFilterSql(clearance);
      const [members, mention] = await Promise.all([
        prismaInternal.$queryRaw<BlogWriter[]>`
          SELECT e.id, e."canonicalName" AS name, count(DISTINCT a.id)::int AS count
          FROM "SourceRecord" s JOIN "Asset" a ON a.id = s."assetId"
            JOIN "AssetEntity" ae ON ae."assetId" = a.id AND ae."roleLabel" = ${AUTHOR_ROLE_LABEL}
            JOIN "Entity" e ON e.id = ae."entityId" AND e.type = 'person'
          WHERE s.url LIKE '%/diary/detail/%' AND a.kind = 'text' AND ${visible}
          GROUP BY e.id, e."canonicalName", e.generation, e.reading
          ORDER BY e.generation NULLS LAST, e.reading NULLS LAST, name`,
        baseRows(clearance, MENTION_BLOGS),
      ]);
      return {
        nina: members.find((m) => m.id === NINA_ENTITY_ID)?.count ?? 0,
        mention: mention.length,
        members: members.filter((m) => m.id !== NINA_ENTITY_ID),
      };
    },
    ["look-back-blog-writers", clearance],
    { revalidate: 3600 }
  )();
}

export interface BlogBody {
  id: string;
  title: string;
  by: string;
  date: string | null;
  url: string | null;
  /** 坂井新奈本人のブログ */
  own: boolean;
  content: string;
  textType: string;
  /** 本文の中の写真。{{IMG:id}} の id → 画像 */
  images: Record<string, string>;
  clips: TextRange[];
  quoted: QuotedRange[];
  /** 新奈の話が出る所に色を付ける言葉 (ほかのメンバーのブログだけ) */
  terms: string[];
  /** 公開後に変わったブログだけ。前の写真も `images` に入る */
  changes: BlogChanges | null;
  /** 公式から消えたと分かった日時 */
  goneAt: string | null;
}

export async function getBlogBody(user: Actor, id: string): Promise<BlogBody | null> {
  const [found, refs, terms] = await Promise.all([
    withSession(user, async (tx) => {
      const asset = await tx.asset.findFirst({
        where: { id, kind: "text", sourceRecords: { some: { url: { contains: "/diary/detail/" } } } },
        select: {
          title: true,
          canonicalDate: true,
          sourceRecords: { select: { url: true, publishedAt: true, metadata: true } },
          texts: { orderBy: { createdAt: "asc" }, select: { id: true, textType: true, content: true } },
          entities: { where: { roleLabel: AUTHOR_ROLE_LABEL, entity: { type: "person" } }, select: { entityId: true, entity: { select: { canonicalName: true } } } },
        },
      });
      const text = asset && (asset.texts.find((t) => t.textType === "body") ?? asset.texts[0]);
      if (!text) return null;
      // ほとんどのブログには版が無い。あるときだけ、前の写真と公式の日時も引く
      const versions = await tx.assetTextRevision.findMany({ where: { assetId: id, assetTextId: text.id }, orderBy: { version: "asc" }, select: { content: true, fetchedAt: true } });
      const imageIds = [...new Set([text, ...versions].flatMap((v) => imageIdsOf(v.content)))];
      const marks = versions.length > 1 ? await tx.assetRelation.findMany({ where: { sourceId: id, relationType: "parent_child" }, select: { targetId: true, metadata: true } }) : [];
      const images = imageIds.length ? await tx.asset.findMany({ where: { id: { in: imageIds } }, select: { id: true, thumbnailUrl: true } }) : [];
      const clips = await tx.dossierItem.findMany({
        where: { assetId: id, ...IS_CLIP },
        orderBy: { createdAt: "asc" },
        select: TEXT_CLIP_SELECT,
      });
      return { asset, text, images, clips, versions, marks };
    }),
    listArticleReferencesForAsset(id, [], user.clearance),
    getNinaTerms(user.clearance),
  ]);
  if (!found) return null;
  const { asset, text, images, clips, versions, marks } = found;
  const src = asset.sourceRecords.find((s) => s.url?.includes("/diary/detail/"));
  const gone = (src?.metadata as { officialGoneAt?: unknown } | null)?.officialGoneAt;
  const officialAt = new Map(marks.map((m) => [m.targetId, markOf(m.metadata).official?.updatedAt ?? null]));
  const own = asset.entities.some((e) => e.entityId === NINA_ENTITY_ID);
  return {
    id,
    title: asset.title.trim() || "(無題)",
    by: asset.entities[0]?.entity.canonicalName ?? "",
    date: toJstDateOnly(src?.publishedAt ?? asset.canonicalDate),
    url: src?.url ?? null,
    own,
    content: text.content,
    textType: text.textType,
    images: Object.fromEntries(images.flatMap((i) => (i.thumbnailUrl ? [[i.id, i.thumbnailUrl]] : []))),
    clips: clips.map((c) => textClip(c, text)),
    quoted: matchArticleQuotes(refs, [text]).ranges[text.id] ?? [],
    terms: own ? [] : terms,
    changes: blogChanges(
      versions.map((v) => ({ content: v.content, fetchedAt: v.fetchedAt.toISOString() })),
      (imageId) => officialAt.get(imageId) ?? null,
      src?.publishedAt?.toISOString() ?? null
    ),
    goneAt: typeof gone === "string" ? gone : null,
  };
}
