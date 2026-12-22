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
import { captionHits, captionExampleText } from "@/lib/dictionary/captions";
import { readSegments } from "@/lib/video/captions";
import { youtubeId, youtubeTimeUrl } from "@/lib/video/watch";
import { countEntry, type Occurrence } from "@/lib/dictionary/count";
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

/** 候補の状態ごとの数と、項目の数 (候補を通さず「語を足す」で作った項目も入る)。どちらも数百行の小さな表 */
export async function countCandidates(clearance: string): Promise<Record<WordCandidateStatus, number> & { entries: number }> {
  const [rows, entries] = await withClearance(clearance, (tx) =>
    Promise.all([tx.wordCandidate.groupBy({ by: ["status"], _count: { _all: true } }), tx.dictionaryEntry.count()]),
  );
  const out = { pending: 0, later: 0, adopted: 0, dismissed: 0, entries };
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

// ---------------------------------------------------------------------------
// 候補に無い語を足す (一覧の「語を足す」)
// ---------------------------------------------------------------------------

export const MAX_TERM_LENGTH = 40;

export interface TermPreview {
  term: string;
  total: number;
  docCount: number;
  bySource: Partial<Record<DictionarySource, number>>;
  monthly: Record<string, number>;
  first: Occurrence | null;
  lastAt: string | null;
  /** はじめて・まんなか・さいご */
  examples: Occurrence[];
  /** もう項目にある (見出し語が同じ) */
  entryId: string | null;
  /** もう候補にある (状態を問わず。採った候補は entryId の方で案内する) */
  candidate: { id: string; status: WordCandidateStatus } | null;
}

function normalizeTerm(term: string): string {
  const t = term.normalize("NFC").trim();
  if (!t) throw new DictionaryInputError("語を入れてください");
  if (t.length > MAX_TERM_LENGTH) throw new DictionaryInputError(`語は ${MAX_TERM_LENGTH} 字までです`);
  return t;
}

/** 語を本人のブログ・トークで数える (動画の字幕は数えない)。もう項目・候補にあれば、それも返す */
export async function previewTerm(clearance: string, term: string): Promise<TermPreview> {
  const t = normalizeTerm(term);
  const [corpus, found] = await Promise.all([
    getCorpusCached(),
    withClearance(clearance, async (tx) => {
      const [entry, cand] = await Promise.all([
        tx.dictionaryEntry.findUnique({ where: { headword: t }, select: { id: true } }),
        tx.wordCandidate.findUnique({ where: { term: t }, select: { id: true, status: true, entryId: true } }),
      ]);
      return { entryId: entry?.id ?? cand?.entryId ?? null, candidate: cand ? { id: cand.id, status: cand.status } : null };
    }),
  ]);
  const c = countEntry([escapeRegExp(t)], corpus);
  const occ = c.occurrences;
  const picks = occ.length ? [...new Set([0, Math.floor(occ.length / 2), occ.length - 1])].map((i) => occ[i]) : [];
  return {
    term: t,
    total: c.total,
    docCount: c.docCount,
    bySource: c.bySource,
    monthly: c.monthly,
    first: c.first,
    lastAt: c.lastAt,
    examples: picks,
    ...found,
  };
}

/**
 * 候補に無い語を項目にする。本人が 1 回も使っていなければ足さない (辞典は本人が使った語だけ)。
 * もう項目にあればその id、候補にあれば候補を採る。返り値は項目の id
 */
export async function addTerm(user: Actor, term: string): Promise<string> {
  const p = await previewTerm(user.clearance, term);
  if (p.entryId) return p.entryId;
  if (p.candidate) return adoptCandidate(user, p.candidate.id);
  if (p.total === 0) throw new DictionaryInputError(`「${p.term}」は本人が使った記録がありません (ブログ・トーク 0 回)。辞典は本人が使った語だけです`);
  const stats: EntryStats = {
    total: p.total,
    docCount: p.docCount,
    bySource: p.bySource,
    monthly: p.monthly,
    lastAt: p.lastAt,
    first: p.first,
    occurrences: p.examples,
    articles: [],
  };
  const entry = await withClearance(user.clearance, (tx) =>
    tx.dictionaryEntry.create({
      data: {
        shortId: generateShortId(),
        headword: p.term,
        reading: /^[\p{sc=Hiragana}\p{sc=Katakana}ー]+$/u.test(p.term) ? kataToHira(p.term) : "",
        kind: /[\p{L}\p{N}]/u.test(p.term) ? "phrase" : "symbol",
        patterns: [escapeRegExp(p.term)],
        stats: stats as unknown as Prisma.InputJsonValue,
        statsAt: new Date(),
        firstAssetId: p.first?.assetId ?? null,
        firstAt: p.first?.at ? new Date(p.first.at) : null,
        createdById: user.id,
        updatedById: user.id,
      },
      select: { id: true },
    }),
  );
  await logAudit({ actorId: user.id, action: "dictionary.add", targetType: "DictionaryEntry", targetId: entry.id });
  // 見つかった使用例 (最大 300) と記事は、応答のあとで数え直して入れる
  recountLater(entry.id);
  return entry.id;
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
    const [others, sources] = await Promise.all([
      tx.dictionaryEntry.findMany({ where: { id: { not: id } }, select: { id: true, headword: true }, orderBy: { headword: "asc" } }),
      exampleSources(tx, e.examples.map((x) => x.assetId)),
    ]);
    const examples: ChosenExample[] = e.examples.map((x) => {
      const src = sources.get(x.assetId);
      const kind = x.sec != null && src?.youtube ? "video" : src?.blog ? "blog" : "talk";
      return {
        assetId: x.assetId,
        text: x.text,
        at: x.at?.toISOString() ?? null,
        sec: x.sec,
        kind,
        title: src?.title ?? "",
        url: kind === "video" && src?.youtube ? youtubeTimeUrl(src.youtube, x.sec ?? 0) : kind === "blog" ? (src?.blog ?? null) : null,
      };
    });
    return { ...e, examples, stats: readStats(e.stats), others };
  });
}

/** 選んだ使用例 (編集画面の「選んだ使用例」)。トークのものはサイトに出ない */
export interface ChosenExample {
  assetId: string;
  text: string;
  at: string | null;
  sec: number | null;
  kind: "blog" | "video" | "talk";
  title: string;
  url: string | null;
}

type Tx = Parameters<Parameters<typeof withClearance>[1]>[0];

/** アセット → タイトル・公式ブログの URL・YouTube の動画 ID (使用例がどこのものか) */
async function exampleSources(tx: Tx, assetIds: string[]): Promise<Map<string, { title: string; blog: string | null; youtube: string | null }>> {
  if (assetIds.length === 0) return new Map();
  const rows = await tx.asset.findMany({
    where: { id: { in: [...new Set(assetIds)] } },
    select: {
      id: true,
      title: true,
      sourceRecords: { where: { OR: [{ url: { contains: "/diary/detail/" } }, { url: { contains: "youtu" } }] }, select: { url: true }, take: 10 },
    },
  });
  return new Map(
    rows.map((a) => {
      const urls = a.sourceRecords.map((r) => r.url).filter((u): u is string => !!u);
      return [
        a.id,
        {
          title: a.title,
          blog: urls.find((u) => u.includes("/diary/detail/")) ?? null,
          youtube: urls.map((u) => youtubeId(u)).find((v): v is string => !!v) ?? null,
        },
      ];
    }),
  );
}

// ---------------------------------------------------------------------------
// 動画の字幕から使用例を探す
// ---------------------------------------------------------------------------

export interface VideoCaptionHit {
  assetId: string;
  title: string;
  at: string | null;
  youtubeId: string;
  sec: number;
  line: string;
  before: string;
  after: string;
  /** 使用例に足すときに保存する文 (前後の字幕を少し付けたもの) */
  text: string;
}

const MAX_CAPTION_HITS = 100;

/**
 * YouTube の字幕から語を探す。字幕のある動画は数十本・数十万字なので、全部読んで空白・全角半角を無視して比べる
 * (字幕は語の途中に空白が入ることがあり、LIKE では取りこぼす)。新しい動画から最大 100 か所
 */
export async function searchVideoCaptions(clearance: string, query: string): Promise<VideoCaptionHit[]> {
  const q = query.trim();
  if (!q) return [];
  const rows = await withClearance(clearance, (tx) =>
    tx.videoCaption.findMany({
      where: { error: null },
      select: {
        assetId: true,
        segments: true,
        asset: { select: { title: true, canonicalDate: true, sourceRecords: { where: { url: { contains: "youtu" } }, select: { url: true }, take: 5 } } },
      },
    }),
  );
  const hits: VideoCaptionHit[] = [];
  const sorted = rows.sort((a, b) => (b.asset.canonicalDate?.getTime() ?? 0) - (a.asset.canonicalDate?.getTime() ?? 0));
  for (const r of sorted) {
    const yt = r.asset.sourceRecords.map((x) => youtubeId(x.url)).find((v): v is string => !!v);
    if (!yt) continue;
    for (const h of captionHits(readSegments(r.segments), q)) {
      hits.push({ assetId: r.assetId, title: r.asset.title, at: r.asset.canonicalDate?.toISOString() ?? null, youtubeId: yt, ...h, text: captionExampleText(h) });
      if (hits.length >= MAX_CAPTION_HITS) return hits;
    }
  }
  return hits;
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
export async function toggleExample(
  user: Actor,
  entryId: string,
  occ: { assetId: string; text: string; at: string | null; sec?: number | null },
  on: boolean,
): Promise<void> {
  await withClearance(user.clearance, async (tx) => {
    if (on) {
      const last = await tx.dictionaryExample.aggregate({ where: { entryId }, _max: { sortOrder: true } });
      await tx.dictionaryExample.upsert({
        where: { entryId_assetId_text: { entryId, assetId: occ.assetId, text: occ.text } },
        create: {
          entryId,
          assetId: occ.assetId,
          text: occ.text,
          at: occ.at ? new Date(occ.at) : null,
          sec: occ.sec ?? null,
          sortOrder: (last._max.sortOrder ?? -1) + 1,
        },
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
  /**
   * 人が選んだ使用例のうちブログと動画のもの (選んだ順)。トークのものは出さない。
   * 動画は `url` がその時刻から始まる YouTube の URL (`&t=754s`) で、`sec` が秒。ブログは `sec: null`
   */
  examples: { kind: "blog" | "video"; at: string | null; title: string; url: string | null; text: string; sec: number | null }[];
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
  const [sources, articles] = await Promise.all([
    withClearance(clearance, (tx) => exampleSources(tx, [...assetIds])),
    articleIds.length
      ? prisma.article.findMany({ where: { id: { in: articleIds }, draft: false }, select: { id: true, shortId: true, title: true } })
      : Promise.resolve([]),
  ]);
  const articleOf = new Map(articles.map((a) => [a.id, a]));
  return entries.map((e) => {
    const s = readStats(e.stats);
    const first = s.first && (!e.firstPinned || s.first.assetId === e.firstAssetId) ? s.first : null;
    const firstIsBlog = e.firstAssetId ? !!sources.get(e.firstAssetId)?.blog : first?.src === "blog";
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
            url: firstIsBlog && e.firstAssetId ? (sources.get(e.firstAssetId)?.blog ?? null) : null,
            text: firstIsBlog ? (first?.text ?? null) : null,
          }
        : null,
      examples: e.examples.flatMap((x): PublicEntry["examples"] => {
        const src = sources.get(x.assetId);
        const at = x.at?.toISOString() ?? null;
        // 動画: 字幕から足した使用例 (秒がある)。トーク (blog でも YouTube でもない) は出さない
        if (x.sec != null && src?.youtube) return [{ kind: "video", at, title: src.title, url: youtubeTimeUrl(src.youtube, x.sec), text: x.text, sec: x.sec }];
        if (src?.blog) return [{ kind: "blog", at, title: src.title, url: src.blog, text: x.text, sec: null }];
        return [];
      }),
      related: e.relatedIds.map((id) => shortIdOf.get(id)).filter((x): x is string => !!x),
      articles: e.articleIds.map((id) => articleOf.get(id)).filter((a): a is NonNullable<typeof a> => !!a).map(({ shortId, title }) => ({ shortId, title })),
    };
  });
}
