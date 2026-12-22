/**
 * 坂井新奈辞典のうち、CLI (候補出し) と cron (数え直し) からも呼ぶ部分。next/* を読み込まない。
 * 本人の文 (ブログ + トーク) は prismaInternal で読み、public / internal だけに明示で絞る
 * (項目・候補は internal で持つので、それより上の文を写さない)。docs/nina-dictionary-design.md
 */
import { Prisma } from "@prisma/client";
import { prisma, prismaInternal } from "@/lib/db";
import { countEntry, sortCorpus, type EntryCount, type Occurrence } from "@/lib/dictionary/count";
import type { Candidate, OtherDoc } from "@/lib/dictionary/candidates";
import { cleanText, wellFormed, compilePattern, type CorpusDoc, type DictionarySource } from "@/lib/dictionary/text";
import { NINA_ENTITY_ID } from "@/lib/nina";

/** 本人の文を読む範囲。confidential 以上の文は項目 (internal) の stats に写さない */
const READABLE = Prisma.sql`a."classification" IN ('public'::"ClearanceLevel", 'internal'::"ClearanceLevel")`;
/** 本人のブログ (メンバー全員のブログが /diary/detail/ なので人物で絞る。blog-quotes.ts と同じ) */
const BLOG_WHERE = Prisma.sql`a.kind = 'text'
  AND EXISTS (SELECT 1 FROM "SourceRecord" s WHERE s."assetId" = a.id AND s.url LIKE '%/diary/detail/%')`;
const IS_NINA = Prisma.sql`EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a.id AND ae."entityId" = ${NINA_ENTITY_ID})`;
/** トーク (メッセージアプリ)。タイトルは「坂井新奈トーク 2026.7.5 12:02」。
 * title には PGroonga 索引があるので `(title || '')` で素の LIKE に落とす */
const TALK_TITLE = /^(.+)トーク 20\d\d\./;

interface RawDoc {
  id: string;
  at: Date | null;
  title: string;
  tt: string;
  content: string;
}

/** 本人のブログ + トーク (文字起こしを含む) を古い順に。cleanText 済み */
export async function loadNinaCorpus(): Promise<CorpusDoc[]> {
  const [blogs, talks] = await Promise.all([
    prismaInternal.$queryRaw<RawDoc[]>`
      SELECT a.id, a."canonicalDate" AS at, a.title, 'body' AS tt, t.content
      FROM "Asset" a JOIN "AssetText" t ON t."assetId" = a.id AND t."textType" = 'body'
      WHERE ${BLOG_WHERE} AND ${IS_NINA} AND ${READABLE}`,
    prismaInternal.$queryRaw<RawDoc[]>`
      SELECT a.id, a."canonicalDate" AS at, a.title, t."textType"::text AS tt, t.content
      FROM "Asset" a JOIN "AssetText" t ON t."assetId" = a.id AND t."textType" IN ('message_body', 'transcript')
      WHERE (a.title || '') LIKE '坂井新奈トーク 20%' AND ${READABLE}`,
  ]);
  const docs: CorpusDoc[] = [
    ...blogs.map((r) => ({ assetId: r.id, src: "blog" as const, at: r.at, title: wellFormed(r.title), text: cleanText(r.content) })),
    ...talks.map((r) => ({
      assetId: r.id,
      src: (r.tt === "transcript" ? "talk_voice" : "talk") as DictionarySource,
      at: r.at,
      title: wellFormed(r.title),
      text: cleanText(r.content),
    })),
  ];
  return sortCorpus(docs);
}

/** 他のメンバーのブログ + トーク (候補出しの比べる相手。CLI 専用) */
export async function loadOtherCorpus(): Promise<OtherDoc[]> {
  const [blogs, talks] = await Promise.all([
    prismaInternal.$queryRaw<{ who: string | null; content: string }[]>`
      SELECT (SELECT e."canonicalName" FROM "AssetEntity" ae JOIN "Entity" e ON e.id = ae."entityId"
              WHERE ae."assetId" = a.id AND e.type = 'person' LIMIT 1) AS who, t.content
      FROM "Asset" a JOIN "AssetText" t ON t."assetId" = a.id AND t."textType" = 'body'
      WHERE ${BLOG_WHERE} AND NOT ${IS_NINA}`,
    prismaInternal.$queryRaw<{ title: string; content: string }[]>`
      SELECT a.title, t.content
      FROM "Asset" a JOIN "AssetText" t ON t."assetId" = a.id AND t."textType" IN ('message_body', 'transcript')
      WHERE (a.title || '') ~ 'トーク 20[0-9][0-9]\\.' AND (a.title || '') NOT LIKE '坂井新奈トーク%'`,
  ]);
  return [
    ...blogs.map((r) => ({ who: r.who ?? "?", text: cleanText(r.content) })),
    ...talks.map((r) => ({ who: TALK_TITLE.exec(r.title)?.[1] ?? "?", text: cleanText(r.content) })),
  ];
}

/**
 * 候補出しの結果を保存する (CLI)。
 * - 新しい語は pending で作る
 * - 前からある語は数字だけ書き換える (状態は保つ。外した語は外したまま)
 * - 前の回の pending で今回出なかった語は消す (あとで・外した・採ったものは残す)
 */
export async function saveCandidates(cands: Candidate[], now = new Date()): Promise<{ created: number; updated: number; removed: number }> {
  const [existing, entries] = await Promise.all([
    prismaInternal.wordCandidate.findMany({ select: { term: true, status: true } }),
    prismaInternal.dictionaryEntry.findMany({ select: { headword: true } }),
  ]);
  const known = new Map(existing.map((e) => [e.term, e.status]));
  // 一覧の「語を足す」で候補を通さずに項目にした語は、候補に出し直さない
  const headwords = new Set(entries.map((e) => e.headword));
  let created = 0;
  let updated = 0;
  for (const c of cands) {
    if (headwords.has(c.term) && !known.has(c.term)) continue;
    const data = {
      pattern: c.pattern,
      score: c.score,
      count: c.count,
      docCount: c.docCount,
      otherCount: c.otherCount,
      otherMembers: c.otherMembers,
      firstAssetId: c.firstAssetId,
      firstAt: c.firstAt ? new Date(c.firstAt) : null,
      monthly: c.monthly,
      bySource: c.bySource,
      examples: c.examples,
      computedAt: now,
    };
    if (known.has(c.term)) {
      await prismaInternal.wordCandidate.update({ where: { term: c.term }, data });
      updated++;
    } else {
      await prismaInternal.wordCandidate.create({ data: { ...data, term: c.term, kind: c.kind } });
      created++;
    }
  }
  const fresh = new Set(cands.map((c) => c.term));
  const stale = existing.filter((e) => e.status === "pending" && !fresh.has(e.term)).map((e) => e.term);
  const removed = stale.length
    ? (await prismaInternal.wordCandidate.deleteMany({ where: { status: "pending", term: { in: stale } } })).count
    : 0;
  return { created, updated, removed };
}

export interface EntryStats {
  total: number;
  docCount: number;
  bySource: Partial<Record<DictionarySource, number>>;
  monthly: Record<string, number>;
  lastAt: string | null;
  first: Occurrence | null;
  occurrences: Occurrence[];
  articles: { id: string; shortId: string; title: string }[];
}

export function readStats(v: Prisma.JsonValue): EntryStats {
  const s = (v ?? {}) as Partial<EntryStats>;
  return {
    total: s.total ?? 0,
    docCount: s.docCount ?? 0,
    bySource: s.bySource ?? {},
    monthly: s.monthly ?? {},
    lastAt: s.lastAt ?? null,
    first: s.first ?? null,
    occurrences: s.occurrences ?? [],
    articles: s.articles ?? [],
  };
}

/**
 * 項目の回数を数え直す (ids を省くと全部)。はじめては firstPinned でなければ書き換える。
 * 記事は非保護テーブルなので素の prisma。書くのは prismaInternal (cron からも呼ぶ)
 */
export async function recountEntries(ids?: string[], corpus?: CorpusDoc[]): Promise<number> {
  const entries = await prismaInternal.dictionaryEntry.findMany({
    where: ids ? { id: { in: ids } } : undefined,
    select: { id: true, patterns: true, firstPinned: true },
  });
  if (entries.length === 0) return 0;
  const [docs, articles] = await Promise.all([
    corpus ?? loadNinaCorpus(),
    prisma.article.findMany({ where: { draft: false }, select: { id: true, shortId: true, title: true, body: true } }),
  ]);
  const now = new Date();
  for (const e of entries) {
    const c: EntryCount = countEntry(e.patterns, docs);
    const regexes = e.patterns.map(compilePattern).filter((r): r is RegExp => r !== null);
    const hitArticles = articles
      .filter((a) => regexes.some((re) => ((re.lastIndex = 0), re.test(a.body))))
      .slice(0, 30)
      .map(({ id, shortId, title }) => ({ id, shortId, title }));
    const stats: EntryStats = { ...c, articles: hitArticles };
    await prismaInternal.dictionaryEntry.update({
      where: { id: e.id },
      data: {
        stats: stats as unknown as Prisma.InputJsonValue,
        statsAt: now,
        ...(e.firstPinned ? {} : { firstAssetId: c.first?.assetId ?? null, firstAt: c.first?.at ? new Date(c.first.at) : null }),
      },
    });
  }
  return entries.length;
}

