import type { ClearanceLevel } from "@prisma/client";
import { prismaInternal, withClearance } from "@/lib/db";
import { accessibleClassifications, classificationFilter, classificationFilterSql } from "@/lib/classification";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { getR2PublicUrl, isR2Configured } from "@/lib/r2";
import { archiveRange, jstDay, type ArchiveRange, type ArchiveVolume } from "@/lib/archive/config";
import { redactTalkItem } from "@/lib/archive/talk";
import { getWordFrequencies, type WordFrequency } from "./wordcloud";
import { listPublicEntries, type PublicEntry } from "./dictionary";

/**
 * Sekai Nina Archive (公開サイトの年鑑。sekai-nina-site#9) の章データ。
 *
 * 公開サイトに載せる前提なので、渡されたクリアランスに関わらず **internal で頭打ち**にする
 * (訪れた場所に機密の聖地を入れない、というオーナーの決定と同じ線)。
 * 集計は `prismaInternal` + 明示の classification フィルタ (RLS 越しの集計は重い。CLAUDE.md)。
 * 0 章 (AI が 1 年を 314 字 / 314 words にまとめる) の材料は機密・有料を含むので、ここでは出さない
 * → `pnpm cli:archive-corpus`
 */

const PUBLISH_CAP: ClearanceLevel = "internal";

/** 渡されたクリアランスと internal の低いほう */
export function archiveClearance(clearance: string): ClearanceLevel {
  const allowed = accessibleClassifications(PUBLISH_CAP);
  return allowed.includes(clearance as ClearanceLevel) ? (clearance as ClearanceLevel) : PUBLISH_CAP;
}

export interface ArchiveCuratedItem {
  id: string;
  kind: "asset_ref" | "external_link" | "external_image";
  sortOrder: number;
  caption: string;
  note: string;
  excerpt: string;
  /** asset_ref のとき。アセットの日付 (JST) */
  date: string | null;
  asset: { id: string; title: string; kind: string; sourceType: string; url: string | null } | null;
  externalUrl: string | null;
  imageUrl: string | null;
}

export interface ArchiveChapters {
  year: number;
  period: { from: string; to: string };
  /** 集計に使った範囲。end は含まない (締めの時刻か期間の終わり) */
  range: { start: string; end: string };
  generatedAt: string;
  clearance: ClearanceLevel;
  numbers: {
    blog: { posts: number; chars: number };
    talk: { messages: number; chars: number };
    words: WordFrequency[];
    lives: {
      total: { lives: number; performances: number; songsPerformed: number; distinctSongs: number; centers: number };
      items: {
        name: string;
        performances: { date: string; venue: string; label: string }[];
        songsPerformed: number;
        distinctSongs: number;
        centers: number;
      }[];
    };
    tv: { count: number; items: { date: string | null; title: string }[] };
  };
  timeline: ArchiveCuratedItem[];
  quotes: ArchiveCuratedItem[];
  firsts: ArchiveCuratedItem[];
  newWords: (PublicEntry & { addedAt: string })[];
  places: {
    name: string;
    latitude: number;
    longitude: number;
    kind: string | null;
    area: string | null;
    visits: { date: string | null; article: { shortId: string; title: string } }[];
  }[];
  sketches: { kind: "meetgreet" | "live"; date: string; name: string; sketchKey: string; url: string | null }[];
}

export async function getArchiveChapters(volume: ArchiveVolume, opts: { clearance: string; until?: Date; wordLimit?: number }): Promise<ArchiveChapters> {
  const clearance = archiveClearance(opts.clearance);
  const range = archiveRange(volume, opts.until);
  const [chars, words, lives, tv, timeline, quotes, firsts, newWords, places, sketches] = await Promise.all([
    countChars(range, clearance),
    getWordFrequencies(opts.wordLimit ?? 80, range.start, clearance, range.end),
    liveNumbers(range, clearance),
    tvAppearances(range, clearance),
    curatedItems(volume.dossiers.timeline, clearance),
    curatedItems(volume.dossiers.quotes, clearance),
    curatedItems(volume.dossiers.firsts, clearance),
    newDictionaryWords(range, clearance),
    visitedPlaces(range, clearance),
    sketchList(range, clearance),
  ]);
  return {
    year: volume.year,
    period: { from: volume.from, to: volume.to },
    range: { start: range.start.toISOString(), end: range.end.toISOString() },
    generatedAt: new Date().toISOString(),
    clearance,
    numbers: { ...chars, words, lives, tv },
    // トーク (有料) の文は載せない (辞典と同じ。src/lib/archive/talk.ts)
    timeline: timeline.map(redactTalkItem),
    quotes: quotes.map(redactTalkItem),
    firsts: firsts.map(redactTalkItem),
    newWords,
    places,
    sketches,
  };
}

// ---------------------------------------------------------------------------
// 2 章 数字で見る1年
// ---------------------------------------------------------------------------

/** ブログ (sourceType=web)・トーク (import) の本文の文字数。定義は stats.ts の getDashboardStats と同じ */
async function countChars(range: ArchiveRange, clearance: ClearanceLevel) {
  const rows = await prismaInternal.$queryRaw<{ src: string; docs: number; chars: number }[]>`
    SELECT a."sourceType"::text AS src, COUNT(DISTINCT a.id)::int AS docs, COALESCE(SUM(LENGTH(t.content)), 0)::int AS chars
    FROM "AssetText" t
    JOIN "Asset" a ON a.id = t."assetId"
    JOIN "AssetEntity" ae ON ae."assetId" = a.id
    WHERE a.kind = 'text' AND a."sourceType" IN ('web', 'import')
      AND t."textType" IN ('body', 'message_body')
      AND ae."entityId" = ${NINA_ENTITY_ID}
      AND a."canonicalDate" >= ${range.start} AND a."canonicalDate" < ${range.end}
      AND ${classificationFilterSql(clearance, "a")}
    GROUP BY 1`;
  const of = (src: string) => rows.find((r) => r.src === src) ?? { docs: 0, chars: 0 };
  return {
    blog: { posts: of("web").docs, chars: of("web").chars },
    talk: { messages: of("import").docs, chars: of("import").chars },
  };
}

/** ライブ: 公演数・延べ披露曲数 (出た曲)・異なり曲数・センター回数 */
async function liveNumbers(range: ArchiveRange, clearance: ClearanceLevel): Promise<ArchiveChapters["numbers"]["lives"]> {
  const lives = await prismaInternal.live.findMany({
    where: { ...classificationFilter(clearance), performances: { some: { date: { gte: range.startDay, lte: range.endDay } } } },
    select: {
      name: true,
      performances: {
        where: { date: { gte: range.startDay, lte: range.endDay } },
        orderBy: [{ date: "asc" }, { sortOrder: "asc" }],
        select: { date: true, venue: true, label: true, setlist: { select: { songId: true, participated: true, center: true } } },
      },
    },
  });
  const allSongs = new Set<string>();
  const items = lives
    .map((l) => {
      const songs = l.performances.flatMap((p) => p.setlist.filter((s) => s.participated));
      for (const s of songs) allSongs.add(s.songId);
      return {
        name: l.name,
        performances: l.performances.map(({ date, venue, label }) => ({ date, venue, label })),
        songsPerformed: songs.length,
        distinctSongs: new Set(songs.map((s) => s.songId)).size,
        centers: songs.filter((s) => s.center).length,
      };
    })
    .sort((a, b) => a.performances[0].date.localeCompare(b.performances[0].date));
  return {
    total: {
      lives: items.length,
      performances: items.reduce((n, i) => n + i.performances.length, 0),
      songsPerformed: items.reduce((n, i) => n + i.songsPerformed, 0),
      distinctSongs: allSongs.size,
      centers: items.reduce((n, i) => n + i.centers, 0),
    },
    items,
  };
}

/** 外番組: 「外番組」タグと坂井新奈が付いたアセット 1 件 = 出演 1 回 */
async function tvAppearances(range: ArchiveRange, clearance: ClearanceLevel): Promise<ArchiveChapters["numbers"]["tv"]> {
  const assets = await prismaInternal.asset.findMany({
    where: {
      ...classificationFilter(clearance),
      canonicalDate: { gte: range.start, lt: range.end },
      AND: [
        { entities: { some: { entity: { type: "tag", normalizedName: "外番組" } } } },
        { entities: { some: { entityId: NINA_ENTITY_ID } } },
      ],
    },
    orderBy: { canonicalDate: "asc" },
    select: { title: true, canonicalDate: true },
  });
  return { count: assets.length, items: assets.map((a) => ({ date: a.canonicalDate ? jstDay(a.canonicalDate) : null, title: a.title })) };
}

// ---------------------------------------------------------------------------
// 1・3・4 章 (人が選ぶ章。章ごとの企画のアイテム)
// ---------------------------------------------------------------------------

async function curatedItems(dossierId: string, clearance: ClearanceLevel): Promise<ArchiveCuratedItem[]> {
  const allowed = accessibleClassifications(clearance);
  const items = await prismaInternal.dossierItem.findMany({
    where: {
      dossierId,
      dossier: classificationFilter(clearance),
      OR: [{ assetId: null }, { asset: classificationFilter(clearance) }],
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      kind: true,
      sortOrder: true,
      caption: true,
      note: true,
      excerpt: true,
      externalUrl: true,
      externalImageKey: true,
      asset: {
        select: {
          id: true,
          title: true,
          kind: true,
          sourceType: true,
          canonicalDate: true,
          classification: true,
          sourceRecords: { where: { url: { not: null } }, orderBy: { createdAt: "asc" }, take: 1, select: { url: true } },
        },
      },
    },
  });
  return items
    .filter((i) => !i.asset || allowed.includes(i.asset.classification))
    .map((i) => ({
      id: i.id,
      kind: i.kind,
      sortOrder: i.sortOrder,
      caption: i.caption,
      note: i.note,
      excerpt: i.excerpt,
      date: i.asset?.canonicalDate ? jstDay(i.asset.canonicalDate) : null,
      asset: i.asset
        ? { id: i.asset.id, title: i.asset.title, kind: i.asset.kind, sourceType: i.asset.sourceType, url: i.asset.sourceRecords[0]?.url ?? null }
        : null,
      externalUrl: i.externalUrl,
      imageUrl: i.externalImageKey && isR2Configured() ? getR2PublicUrl(i.externalImageKey) : null,
    }));
}

// ---------------------------------------------------------------------------
// 5 章 今年の新語 (坂井新奈辞典で期間内に作った項目)
// ---------------------------------------------------------------------------

async function newDictionaryWords(range: ArchiveRange, clearance: ClearanceLevel): Promise<ArchiveChapters["newWords"]> {
  const added = await withClearance(clearance, (tx) =>
    tx.dictionaryEntry.findMany({
      where: { published: true, createdAt: { gte: range.start, lt: range.end } },
      select: { shortId: true, createdAt: true },
    }),
  );
  if (added.length === 0) return [];
  const addedAt = new Map(added.map((e) => [e.shortId, e.createdAt.toISOString()]));
  const entries = await listPublicEntries(clearance);
  return entries
    .filter((e) => addedAt.has(e.shortId))
    .map((e) => ({ ...e, addedAt: addedAt.get(e.shortId)! }))
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

// ---------------------------------------------------------------------------
// 6 章 今年訪れた場所 (日付が期間内の記事に紐づく聖地)
// ---------------------------------------------------------------------------

async function visitedPlaces(range: ArchiveRange, clearance: ClearanceLevel): Promise<ArchiveChapters["places"]> {
  const rows = await prismaInternal.articlePlace.findMany({
    where: {
      article: { draft: false, date: { gte: range.start, lt: range.end } },
      place: { ...classificationFilter(clearance), status: "confirmed" },
    },
    orderBy: [{ article: { date: "asc" } }, { sortOrder: "asc" }],
    select: {
      article: { select: { shortId: true, title: true, date: true } },
      place: { select: { id: true, latitude: true, longitude: true, kind: true, area: true, entity: { select: { canonicalName: true } } } },
    },
  });
  const byPlace = new Map<string, ArchiveChapters["places"][number]>();
  for (const r of rows) {
    const p = byPlace.get(r.place.id) ?? {
      name: r.place.entity.canonicalName,
      latitude: r.place.latitude,
      longitude: r.place.longitude,
      kind: r.place.kind,
      area: r.place.area,
      visits: [],
    };
    p.visits.push({ date: r.article.date ? jstDay(r.article.date) : null, article: { shortId: r.article.shortId, title: r.article.title } });
    byPlace.set(r.place.id, p);
  }
  return [...byPlace.values()];
}

// ---------------------------------------------------------------------------
// 7 章 衣装スケッチ (ミーグリ・ライブのページのスケッチ)
// ---------------------------------------------------------------------------

async function sketchList(range: ArchiveRange, clearance: ClearanceLevel): Promise<ArchiveChapters["sketches"]> {
  const url = (key: string) => (isR2Configured() ? getR2PublicUrl(key) : null);
  const [meetgreets, lives] = await Promise.all([
    prismaInternal.meetGreet.findMany({
      where: { ...classificationFilter(clearance), sketchKey: { not: null }, date: { gte: range.startDay, lte: range.endDay } },
      orderBy: { date: "asc" },
      select: { date: true, single: true, label: true, sketchKey: true },
    }),
    prismaInternal.live.findMany({
      where: {
        ...classificationFilter(clearance),
        sketchKey: { not: null },
        performances: { some: { date: { gte: range.startDay, lte: range.endDay } } },
      },
      select: {
        name: true,
        sketchKey: true,
        performances: { where: { date: { gte: range.startDay, lte: range.endDay } }, orderBy: { date: "asc" }, take: 1, select: { date: true } },
      },
    }),
  ]);
  return [
    ...meetgreets.map((m) => ({
      kind: "meetgreet" as const,
      date: m.date,
      name: [m.single, m.label].filter(Boolean).join(" "),
      sketchKey: m.sketchKey!,
      url: url(m.sketchKey!),
    })),
    ...lives.map((l) => ({ kind: "live" as const, date: l.performances[0].date, name: l.name, sketchKey: l.sketchKey!, url: url(l.sketchKey!) })),
  ].sort((a, b) => a.date.localeCompare(b.date));
}

