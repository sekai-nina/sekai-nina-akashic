/**
 * 坂井新奈辞典 (docs/nina-dictionary-design.md)。
 *
 * - 候補 (`WordCandidate`): `pnpm cli:dictionary-candidates` (sekai の週 1 回) が `saveCandidates` で作り直す。
 *   人が `/dictionary` で 採る・あとで・外す。外した・採った語は作り直しでも状態を保つ
 * - 項目 (`DictionaryEntry`): 採ると下書きができる。意味はオーナーが書き、回数・はじめて・見つかった使用例は
 *   `recountEntries` (毎日の cron と保存のたび) が本人の文から数え直して `stats` に置く
 * - 使用例 (`DictionaryExample`): 見つかった使用例から人が選んだもの。サイト (API) に出すのはブログのものだけ
 *
 * 本人の文 (ブログ + トーク) はどれも `internal` なので、項目・候補も `internal` で持つ。
 * 文を読むのは `prismaInternal` (RLS をバイパスして `public` / `internal` だけに明示で絞る)。
 * 人が触る読み書きは `withClearance`。
 */
import type { DictionaryKind, Prisma, WordCandidateStatus } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { after } from "next/server";
import { prisma, withClearance } from "@/lib/db";
import { generateShortId } from "@/lib/articles/create";
import { compilePattern, escapeRegExp, kataToHira, type CorpusDoc, type DictionarySource } from "@/lib/dictionary/text";
import { logAudit } from "./audit";
import { loadNinaCorpus, readStats, recountEntries, type EntryStats } from "./dictionary-corpus";

export { readStats, type EntryStats } from "./dictionary-corpus";

export class DictionaryInputError extends Error {}

/** 画面の操作 (採る・保存) で毎回 3,000 件を読み直さないよう 10 分持つ。Date は文字列で戻るので直す */
const cachedCorpus = unstable_cache(async () => loadNinaCorpus(), ["dictionary-corpus-v1"], { revalidate: 600 });
async function getCorpusCached(): Promise<CorpusDoc[]> {
  const docs = await cachedCorpus();
  return docs.map((d) => ({ ...d, at: d.at ? new Date(d.at) : null }));
}

// ---------------------------------------------------------------------------
// 候補
// ---------------------------------------------------------------------------

export interface CandidateExample {
  assetId: string;
  at: string | null;
  src: DictionarySource;
  title: string;
  text: string;
}

export interface CandidateRow {
  id: string;
  term: string;
  kind: DictionaryKind | null;
  score: number;
  count: number;
  docCount: number;
  otherCount: number;
  otherMembers: number;
  firstAt: string | null;
  monthly: Record<string, number>;
  bySource: Partial<Record<DictionarySource, number>>;
  examples: CandidateExample[];
  status: WordCandidateStatus;
  entryId: string | null;
  computedAt: string;
}

export async function listCandidates(clearance: string, status: WordCandidateStatus): Promise<CandidateRow[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.wordCandidate.findMany({ where: { status }, orderBy: status === "pending" ? { score: "desc" } : { decidedAt: "desc" }, take: 500 }),
  );
  return rows.map((r) => ({
    id: r.id,
    term: r.term,
    kind: r.kind,
    score: r.score,
    count: r.count,
    docCount: r.docCount,
    otherCount: r.otherCount,
    otherMembers: r.otherMembers,
    firstAt: r.firstAt?.toISOString() ?? null,
    monthly: (r.monthly ?? {}) as Record<string, number>,
    bySource: (r.bySource ?? {}) as CandidateRow["bySource"],
    examples: (r.examples ?? []) as unknown as CandidateExample[],
    status: r.status,
    entryId: r.entryId,
    computedAt: r.computedAt.toISOString(),
  }));
}

export async function countCandidates(clearance: string): Promise<Record<WordCandidateStatus, number>> {
  const rows = await withClearance(clearance, (tx) => tx.wordCandidate.groupBy({ by: ["status"], _count: { _all: true } }));
  const out: Record<WordCandidateStatus, number> = { pending: 0, later: 0, adopted: 0, dismissed: 0 };
  for (const r of rows) out[r.status] = r._count._all;
  return out;
}

interface Actor {
  id: string;
  clearance: string;
}

/**
 * 候補を あとで・外す・戻す。採るのは adoptCandidate
 */
export async function setCandidateStatus(user: Actor, id: string, status: Exclude<WordCandidateStatus, "adopted">): Promise<void> {
  await withClearance(user.clearance, (tx) =>
    tx.wordCandidate.update({
      where: { id },
      data: { status, decidedById: status === "pending" ? null : user.id, decidedAt: status === "pending" ? null : new Date() },
    }),
  );
}

/** 採る: 候補から項目の下書きを作り、すぐ数える。返り値は項目の id */
export async function adoptCandidate(user: Actor, id: string): Promise<string> {
  const entryId = await withClearance(user.clearance, async (tx) => {
    const c = await tx.wordCandidate.findUnique({ where: { id } });
    if (!c) throw new DictionaryInputError("候補が見つかりません");
    if (c.entryId) return c.entryId;
    const same = await tx.dictionaryEntry.findUnique({ where: { headword: c.term }, select: { id: true } });
    const entry =
      same ??
      (await tx.dictionaryEntry.create({
        data: {
          shortId: generateShortId(),
          headword: c.term,
          reading: /^[\p{sc=Hiragana}\p{sc=Katakana}ー]+$/u.test(c.term) ? kataToHira(c.term) : "",
          kind: c.kind ?? "phrase",
          patterns: [c.pattern],
          // 数え直し (本人の文を読むので 7 秒ほど) は返したあとで回す。それまでは候補の数字を見せる
          stats: statsFromCandidate(c) as unknown as Prisma.InputJsonValue,
          statsAt: c.computedAt,
          firstAssetId: c.firstAssetId,
          firstAt: c.firstAt,
          createdById: user.id,
          updatedById: user.id,
          examples: {
            create: ((c.examples ?? []) as unknown as CandidateExample[]).slice(0, 2).map((e, i) => ({
              assetId: e.assetId,
              text: e.text,
              at: e.at ? new Date(e.at) : null,
              sortOrder: i,
            })),
          },
        },
        select: { id: true },
      }));
    await tx.wordCandidate.update({
      where: { id },
      data: { status: "adopted", entryId: entry.id, decidedById: user.id, decidedAt: new Date() },
    });
    return entry.id;
  });
  await logAudit({ actorId: user.id, action: "dictionary.adopt", targetType: "DictionaryEntry", targetId: entryId });
  recountLater(entryId);
  return entryId;
}

/** 画面の操作を待たせないよう、数え直しは応答を返したあとに回す (失敗しても毎日の cron が拾う) */
function recountLater(entryId: string) {
  after(async () => {
    try {
      // 画面は毎回描くので、ここで描き直しを頼まなくても次に開けば新しい数字が出る
      await recountEntries([entryId], await getCorpusCached());
    } catch (e) {
      console.error(`[dictionary] 数え直しに失敗 ${entryId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
}

/** 採った直後に見せる数字 (候補出しのときの数え)。見つかった使用例は候補の例文 3 件だけ */
function statsFromCandidate(c: { count: number; docCount: number; monthly: Prisma.JsonValue; bySource: Prisma.JsonValue; examples: Prisma.JsonValue }): EntryStats {
  const examples = (c.examples ?? []) as unknown as CandidateExample[];
  const monthly = (c.monthly ?? {}) as Record<string, number>;
  return {
    total: c.count,
    docCount: c.docCount,
    bySource: (c.bySource ?? {}) as EntryStats["bySource"],
    monthly,
    lastAt: examples.at(-1)?.at ?? null,
    first: examples[0] ?? null,
    occurrences: examples,
    articles: [],
  };
}

// ---------------------------------------------------------------------------
// 項目
// ---------------------------------------------------------------------------

export interface EntryListRow {
  id: string;
  shortId: string;
  headword: string;
  reading: string;
  kind: DictionaryKind;
  total: number;
  firstAt: string | null;
  published: boolean;
  hasMeaning: boolean;
  updatedAt: string;
}

export async function listEntries(clearance: string): Promise<EntryListRow[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.dictionaryEntry.findMany({
      orderBy: [{ reading: "asc" }, { headword: "asc" }],
      select: { id: true, shortId: true, headword: true, reading: true, kind: true, stats: true, firstAt: true, published: true, meaning: true, updatedAt: true },
    }),
  );
  return rows.map((r) => ({
    id: r.id,
    shortId: r.shortId,
    headword: r.headword,
    reading: r.reading,
    kind: r.kind,
    total: readStats(r.stats).total,
    firstAt: r.firstAt?.toISOString() ?? null,
    published: r.published,
    hasMeaning: r.meaning.trim().length > 0,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function getEntry(clearance: string, id: string) {
  return withClearance(clearance, async (tx) => {
    const e = await tx.dictionaryEntry.findUnique({
      where: { id },
      include: { examples: { orderBy: [{ sortOrder: "asc" }, { at: "asc" }] } },
    });
    if (!e) return null;
    const others = await tx.dictionaryEntry.findMany({ where: { id: { not: id } }, select: { id: true, headword: true }, orderBy: { headword: "asc" } });
    return { ...e, stats: readStats(e.stats), others };
  });
}

export interface EntryInput {
  headword: string;
  reading: string;
  kind: DictionaryKind;
  meaning: string;
  patterns: string[];
  published: boolean;
  relatedIds: string[];
  articleIds: string[];
}

export async function saveEntry(user: Actor, id: string, input: EntryInput): Promise<void> {
  const headword = input.headword.trim();
  if (!headword) throw new DictionaryInputError("見出し語を入れてください");
  const patterns = input.patterns.map((p) => p.trim()).filter(Boolean);
  if (patterns.length === 0) patterns.push(escapeRegExp(headword));
  const bad = patterns.filter((p) => compilePattern(p) === null);
  if (bad.length) throw new DictionaryInputError(`数える書き方が正規表現として読めないか、空の文字に当たります: ${bad.join(" / ")}`);
  const reading = input.reading.trim();
  if (reading && !/^[\p{sc=Hiragana}ー・\s]+$/u.test(reading)) throw new DictionaryInputError("読みはひらがなで書いてください (記号の語は空でよい)");

  const before = await withClearance(user.clearance, async (tx) => {
    const cur = await tx.dictionaryEntry.findUnique({ where: { id }, select: { patterns: true } });
    if (!cur) throw new DictionaryInputError("項目が見つかりません");
    const clash = await tx.dictionaryEntry.findFirst({ where: { headword, id: { not: id } }, select: { id: true } });
    if (clash) throw new DictionaryInputError(`「${headword}」はほかの項目にあります`);
    await tx.dictionaryEntry.update({
      where: { id },
      data: {
        headword,
        reading,
        kind: input.kind,
        meaning: input.meaning.trim(),
        patterns,
        published: input.published,
        relatedIds: input.relatedIds.filter((r) => r !== id),
        articleIds: input.articleIds,
        updatedById: user.id,
      },
    });
    return cur.patterns;
  });
  await logAudit({ actorId: user.id, action: "dictionary.save", targetType: "DictionaryEntry", targetId: id });
  if (before.join("\n") !== patterns.join("\n")) recountLater(id);
}

/** 見つかった使用例を、選んだ使用例に入れる・外す */
export async function toggleExample(user: Actor, entryId: string, occ: { assetId: string; text: string; at: string | null }, on: boolean): Promise<void> {
  await withClearance(user.clearance, async (tx) => {
    if (on) {
      const last = await tx.dictionaryExample.aggregate({ where: { entryId }, _max: { sortOrder: true } });
      await tx.dictionaryExample.upsert({
        where: { entryId_assetId_text: { entryId, assetId: occ.assetId, text: occ.text } },
        create: { entryId, assetId: occ.assetId, text: occ.text, at: occ.at ? new Date(occ.at) : null, sortOrder: (last._max.sortOrder ?? -1) + 1 },
        update: {},
      });
    } else {
      await tx.dictionaryExample.deleteMany({ where: { entryId, assetId: occ.assetId, text: occ.text } });
    }
  });
}

/** 項目を消す。候補は「外した」に戻す (次の候補出しで出さない) */
export async function deleteEntry(user: Actor, id: string): Promise<void> {
  await withClearance(user.clearance, async (tx) => {
    await tx.wordCandidate.updateMany({ where: { entryId: id }, data: { status: "dismissed", decidedById: user.id, decidedAt: new Date() } });
    await tx.dictionaryEntry.delete({ where: { id } });
  });
  await logAudit({ actorId: user.id, action: "dictionary.delete", targetType: "DictionaryEntry", targetId: id });
}

// ---------------------------------------------------------------------------
// サイト向け (API)
// ---------------------------------------------------------------------------

export interface PublicEntry {
  shortId: string;
  headword: string;
  reading: string;
  kind: DictionaryKind;
  meaning: string;
  stats: {
    total: number;
    bySource: Partial<Record<"blog" | "talk", number>>;
    monthly: Record<string, number>;
    firstAt: string | null;
    lastAt: string | null;
  };
  /** はじめて。トークならば日付と出どころだけ (文は出さない) */
  first: { at: string | null; source: "blog" | "talk"; title: string | null; url: string | null; text: string | null } | null;
  /** 人が選んだ使用例のうちブログのもの */
  examples: { at: string | null; title: string; url: string | null; text: string }[];
  related: string[];
  articles: { shortId: string; title: string }[];
}

/**
 * 公開する項目 (published) を、サイトのビルド向けに組み立てる。
 * トークの文はここで落とす (オーナーの方針: サイトには回数と時期だけ)。トークの文字起こしは「トーク」に数える
 */
export async function listPublicEntries(clearance: string): Promise<PublicEntry[]> {
  const entries = await withClearance(clearance, (tx) =>
    tx.dictionaryEntry.findMany({
      where: { published: true },
      include: { examples: { orderBy: [{ sortOrder: "asc" }, { at: "asc" }] } },
      orderBy: [{ reading: "asc" }, { headword: "asc" }],
    }),
  );
  const shortIdOf = new Map(entries.map((e) => [e.id, e.shortId]));
  const assetIds = new Set<string>();
  for (const e of entries) {
    if (e.firstAssetId) assetIds.add(e.firstAssetId);
    for (const x of e.examples) assetIds.add(x.assetId);
  }
  const articleIds = [...new Set(entries.flatMap((e) => e.articleIds))];
  const [blogUrls, articles] = await Promise.all([
    blogUrlsOf(clearance, [...assetIds]),
    articleIds.length
      ? prisma.article.findMany({ where: { id: { in: articleIds }, draft: false }, select: { id: true, shortId: true, title: true } })
      : Promise.resolve([]),
  ]);
  const articleOf = new Map(articles.map((a) => [a.id, a]));
  return entries.map((e) => {
    const s = readStats(e.stats);
    const first = s.first && (!e.firstPinned || s.first.assetId === e.firstAssetId) ? s.first : null;
    const firstIsBlog = e.firstAssetId ? blogUrls.has(e.firstAssetId) : first?.src === "blog";
    return {
      shortId: e.shortId,
      headword: e.headword,
      reading: e.reading,
      kind: e.kind,
      meaning: e.meaning,
      stats: {
        total: s.total,
        bySource: { blog: s.bySource.blog ?? 0, talk: (s.bySource.talk ?? 0) + (s.bySource.talk_voice ?? 0) },
        monthly: s.monthly,
        firstAt: e.firstAt?.toISOString() ?? null,
        lastAt: s.lastAt,
      },
      first: e.firstAt
        ? {
            at: e.firstAt.toISOString(),
            source: firstIsBlog ? "blog" : "talk",
            title: firstIsBlog ? (first?.title ?? null) : null,
            url: firstIsBlog && e.firstAssetId ? (blogUrls.get(e.firstAssetId)?.url ?? null) : null,
            text: firstIsBlog ? (first?.text ?? null) : null,
          }
        : null,
      examples: e.examples
        .filter((x) => blogUrls.has(x.assetId))
        .map((x) => ({ at: x.at?.toISOString() ?? null, title: blogUrls.get(x.assetId)!.title, url: blogUrls.get(x.assetId)!.url, text: x.text })),
      related: e.relatedIds.map((id) => shortIdOf.get(id)).filter((x): x is string => !!x),
      articles: e.articleIds.map((id) => articleOf.get(id)).filter((a): a is NonNullable<typeof a> => !!a).map(({ shortId, title }) => ({ shortId, title })),
    };
  });
}

/** ブログのアセット → 公式ブログの URL とタイトル (ブログでないアセットは入らない) */
async function blogUrlsOf(clearance: string, assetIds: string[]): Promise<Map<string, { url: string | null; title: string }>> {
  if (assetIds.length === 0) return new Map();
  const rows = await withClearance(clearance, (tx) =>
    tx.sourceRecord.findMany({
      where: { assetId: { in: assetIds }, url: { contains: "/diary/detail/" } },
      select: { assetId: true, url: true, asset: { select: { title: true } } },
    }),
  );
  return new Map(rows.map((r) => [r.assetId, { url: r.url, title: r.asset.title }]));
}
