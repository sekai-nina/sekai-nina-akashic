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
import type { DictionaryEntry, DictionaryKind, Prisma, WordCandidate, WordCandidateStatus } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { prisma, withClearance, withSession, type TransactionClient } from "@/lib/db";
import { generateShortId } from "@/lib/articles/create";
import { compilePattern, escapeRegExp, kataToHira, type CorpusDoc, type DictionarySource } from "@/lib/dictionary/text";
import { captionHits, captionExampleText } from "@/lib/dictionary/captions";
import { readSegments } from "@/lib/video/captions";
import { youtubeId, youtubeTimeUrl } from "@/lib/video/watch";
import { countEntry, type Occurrence } from "@/lib/dictionary/count";
import { earliestManual, normalizeManualUrl } from "@/lib/dictionary/manual";
import { layoutSenses, lookupWords, placeOf, readSenses, SUPPLEMENT, type Sense } from "@/lib/dictionary/senses";
import { runLater } from "@/lib/run-later";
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
 * 候補に無い語を項目にする。もう項目にあればその id、候補にあれば候補を採る。返り値は項目の id。
 * 本人の文 (ブログ・トーク) に 0 回でも足せる: 動画など文字になっていないところで使っていれば、
 * 使用例を手で足す (オーナー 2026-12-23)。回数は 0 のまま
 */
export async function addTerm(user: Actor, term: string, onCreated?: OnEntryCreated): Promise<string> {
  const p = await previewTerm(user.clearance, term);
  if (p.entryId) return p.entryId;
  if (p.candidate) return adoptCandidate(user, p.candidate.id, onCreated);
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
  const entry = await withSession(user, async (tx) => {
    const created = await tx.dictionaryEntry.create({
      data: {
        shortId: generateShortId(),
        headword: p.term,
        reading: /^[\p{sc=Hiragana}\p{sc=Katakana}ー]+$/u.test(p.term) ? kataToHira(p.term) : "",
        kind: /[\p{L}\p{N}]/u.test(p.term) ? null : "symbol",
        patterns: [escapeRegExp(p.term)],
        stats: stats as unknown as Prisma.InputJsonValue,
        statsAt: new Date(),
        firstAssetId: p.first?.assetId ?? null,
        firstAt: p.first?.at ? new Date(p.first.at) : null,
        createdById: user.id,
        updatedById: user.id,
      },
    });
    await onCreated?.(tx, created, null);
    return created;
  });
  await logAudit({ actorId: user.id, action: "dictionary.add", targetType: "DictionaryEntry", targetId: entry.id });
  // 見つかった使用例 (最大 300) と記事は、応答のあとで数え直して入れる
  recountLater(entry.id);
  return entry.id;
}

/**
 * 項目を作ったのと同じトランザクションで呼ばれる (ふぃたんの「元に戻す」の記録と、意味の書き込み用)。
 * `candidate` は、候補を採って作ったときの、採る前の候補
 */
export type OnEntryCreated = (tx: TransactionClient, entry: DictionaryEntry, candidate: WordCandidate | null) => Promise<void>;

/** 採る: 候補から項目の下書きを作り、すぐ数える。返り値は項目の id */
export async function adoptCandidate(user: Actor, id: string, onCreated?: OnEntryCreated): Promise<string> {
  const entryId = await withSession(user, async (tx) => {
    const c = await tx.wordCandidate.findUnique({ where: { id } });
    if (!c) throw new DictionaryInputError("候補が見つかりません");
    if (c.entryId) return c.entryId;
    const same = await tx.dictionaryEntry.findUnique({ where: { headword: c.term } });
    const entry =
      same ??
      (await tx.dictionaryEntry.create({
        data: {
          shortId: generateShortId(),
          headword: c.term,
          reading: /^[\p{sc=Hiragana}\p{sc=Katakana}ー]+$/u.test(c.term) ? kataToHira(c.term) : "",
          kind: c.kind,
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
      }));
    await tx.wordCandidate.update({
      where: { id },
      data: { status: "adopted", entryId: entry.id, decidedById: user.id, decidedAt: new Date() },
    });
    if (!same) await onCreated?.(tx, entry, c);
    return entry.id;
  });
  await logAudit({ actorId: user.id, action: "dictionary.adopt", targetType: "DictionaryEntry", targetId: entryId });
  recountLater(entryId);
  return entryId;
}

/** 画面の操作を待たせないよう、数え直しは応答を返したあとに回す (失敗しても毎日の cron が拾う) */
export function recountLater(entryId: string) {
  runLater(async () => {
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
  kind: DictionaryKind | null;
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
    const examples: ChosenExample[] = e.examples.map((x) => ({
      id: x.id,
      assetId: x.assetId,
      text: x.text,
      at: x.at?.toISOString() ?? null,
      senseId: x.senseId,
      ...describeExample(x, sources),
    }));
    const manualFirst = earliestManual(e.firstAt, e.examples);
    const first = manualFirst
      ? { at: manualFirst.at!.toISOString(), manual: true, title: manualFirst.source ?? "" }
      : e.firstAt
        ? { at: e.firstAt.toISOString(), manual: false, title: "" }
        : null;
    return { ...e, moreSenses: readSenses(e.moreSenses), examples, first, stats: readStats(e.stats), others };
  });
}

/** 選んだ使用例 (編集画面の「選んだ使用例」)。トークのものはサイトに出ない */
export interface ChosenExample {
  id: string;
  assetId: string | null;
  text: string;
  at: string | null;
  sec: number | null;
  /** blog / video / other はサイトに出る (other は手で足したその他の出典)。talk は出ない */
  kind: "blog" | "video" | "talk" | "other";
  /** 手で足した使用例 (回数には入らない) */
  manual: boolean;
  title: string;
  url: string | null;
  /** 付ける先 (src/lib/dictionary/senses.ts の placeOf で読む) */
  senseId: string | null;
}

type ExampleRow = { assetId: string | null; sec: number | null; manual: boolean; source: string | null; url: string | null };
type ExampleSources = Map<string, { title: string; blog: string | null; youtube: string | null }>;

/** 使用例の種類・題・URL。動画の URL はその時刻から始まるもの (YouTube なら &t=) */
function describeExample(x: ExampleRow, sources: ExampleSources): Pick<ChosenExample, "kind" | "manual" | "title" | "url" | "sec"> {
  if (x.manual) {
    if (x.url && x.sec != null) {
      const yt = youtubeId(x.url);
      return { kind: "video", manual: true, title: x.source ?? "", url: yt ? youtubeTimeUrl(yt, x.sec) : x.url, sec: x.sec };
    }
    return { kind: "other", manual: true, title: x.source ?? "", url: x.url, sec: null };
  }
  const src = x.assetId ? sources.get(x.assetId) : undefined;
  if (x.sec != null && src?.youtube) return { kind: "video", manual: false, title: src.title, url: youtubeTimeUrl(src.youtube, x.sec), sec: x.sec };
  if (src?.blog) return { kind: "blog", manual: false, title: src.title, url: src.blog, sec: null };
  return { kind: "talk", manual: false, title: src?.title ?? "", url: null, sec: x.sec };
}

type Tx = Parameters<Parameters<typeof withClearance>[1]>[0];

/** アセット → タイトル・公式ブログの URL・YouTube の動画 ID (使用例がどこのものか) */
async function exampleSources(tx: Tx, assetIds: (string | null)[]): Promise<ExampleSources> {
  const ids = [...new Set(assetIds.filter((a): a is string => !!a))];
  if (ids.length === 0) return new Map();
  const rows = await tx.asset.findMany({
    where: { id: { in: ids } },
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
const HITS_PER_VIDEO = 4;

/**
 * YouTube の字幕から語を探す。字幕のある動画は数十本・数十万字なので、全部読んで空白・全角半角を無視して比べる
 * (字幕は語の途中に空白が入ることがあり、LIKE では取りこぼす)。新しい動画から最大 100 か所
 */
export async function searchVideoCaptions(clearance: string, query: string | readonly string[]): Promise<VideoCaptionHit[]> {
  const words = [...new Set([query].flat().map((q) => q.trim()).filter(Boolean))];
  if (!words.length) return [];
  return hitsIn(await loadCaptions(clearance), words, MAX_CAPTION_HITS);
}

/** 分かっている動画の字幕から、どれかの言葉が出る所を全部返す (使用例に選んだ場面が本当にあるかを確かめる) */
export async function findCaptionsIn(clearance: string, assetIds: string[], words: string[]): Promise<VideoCaptionHit[]> {
  return hitsIn(await loadCaptions(clearance, assetIds), [...new Set(words)], Infinity);
}

const loadCaptions = (clearance: string, assetIds?: string[]) =>
  withClearance(clearance, (tx) =>
    tx.videoCaption.findMany({
      where: { error: null, ...(assetIds ? { assetId: { in: assetIds } } : {}) },
      select: {
        assetId: true,
        segments: true,
        asset: { select: { title: true, canonicalDate: true, sourceRecords: { where: { url: { contains: "youtu" } }, select: { url: true }, take: 5 } } },
      },
    }),
  );

function hitsIn(rows: Awaited<ReturnType<typeof loadCaptions>>, words: string[], max: number): VideoCaptionHit[] {
  const hits: VideoCaptionHit[] = [];
  const sorted = rows.sort((a, b) => (b.asset.canonicalDate?.getTime() ?? 0) - (a.asset.canonicalDate?.getTime() ?? 0));
  for (const r of sorted) {
    const yt = r.asset.sourceRecords.map((x) => youtubeId(x.url)).find((v): v is string => !!v);
    if (!yt) continue;
    const segments = readSegments(r.segments);
    // 1 本の動画から出す数は、一覧 (上限あり) のときだけ絞る。いくつかの語を一度に探すときは、1 本で埋まらないように数か所まで
    const found = words.flatMap((w) => (max === Infinity ? captionHits(segments, w, max) : captionHits(segments, w)));
    const many = max !== Infinity && words.length > 1;
    for (const h of many ? [...new Map(found.map((x) => [x.sec, x])).values()].sort((a, b) => a.sec - b.sec).slice(0, HITS_PER_VIDEO) : found) {
      hits.push({ assetId: r.assetId, title: r.asset.title, at: r.asset.canonicalDate?.toISOString() ?? null, youtubeId: yt, ...h, text: captionExampleText(h) });
      if (hits.length >= max) return hits;
    }
  }
  return hits;
}

export interface EntryInput {
  headword: string;
  reading: string;
  kind: DictionaryKind | null;
  meaning: string;
  patterns: string[];
  published: boolean;
  relatedIds: string[];
  articleIds: string[];
  readingUnconfirmed: boolean;
  partOfSpeech: string | null;
  /** ②以降の語釈。①は meaning */
  moreSenses: Sense[];
  supplement: string;
  /** 検索だけに使う言葉 */
  aliases: string[];
  symbolName: string | null;
}

/** 画面の保存と同じ検査。直した値を返す */
export function checkEntryInput(id: string, input: EntryInput): EntryInput {
  const headword = input.headword.trim();
  if (!headword) throw new DictionaryInputError("見出し語を入れてください");
  const patterns = input.patterns.map((p) => p.trim()).filter(Boolean);
  if (patterns.length === 0) patterns.push(escapeRegExp(headword));
  const bad = patterns.filter((p) => compilePattern(p) === null);
  if (bad.length) throw new DictionaryInputError(`数える書き方が正規表現として読めないか、空の文字に当たります: ${bad.join(" / ")}`);
  const reading = input.reading.trim();
  if (reading && !/^[\p{sc=Hiragana}ー・\s]+$/u.test(reading)) throw new DictionaryInputError("読みはひらがなで書いてください (記号の語は空でよい)");
  const meaning = input.meaning.trim();
  const moreSenses = input.moreSenses.map((s) => ({ id: s.id, text: s.text.trim() })).filter((s) => s.text);
  if (moreSenses.length && !meaning) throw new DictionaryInputError("①の語釈が空です。②以降は、①を書いてから足してください");
  if (new Set(moreSenses.map((s) => s.id)).size !== moreSenses.length || moreSenses.some((s) => !s.id || s.id === SUPPLEMENT)) throw new DictionaryInputError("語釈の印が正しくありません。画面を開き直してください");
  return {
    headword,
    reading,
    kind: input.kind,
    meaning,
    patterns,
    published: input.published,
    relatedIds: input.relatedIds.filter((r) => r !== id),
    articleIds: input.articleIds,
    readingUnconfirmed: input.readingUnconfirmed,
    partOfSpeech: input.partOfSpeech?.trim() || null,
    moreSenses,
    supplement: input.supplement.trim(),
    aliases: [...new Set(input.aliases.map((a) => a.trim()).filter((a) => a && a !== headword))],
    symbolName: input.symbolName?.trim() || null,
  };
}

/**
 * 項目を保存する。`input` に関数を渡すと、行を握ってから今の値をもとに作る (一部だけ変えるとき・確かめてから変えるとき)。
 * `onSaved` は同じトランザクションの中で、変える前と後の値を受け取る
 */
export async function saveEntry(
  user: Actor,
  id: string,
  input: EntryInput | ((current: DictionaryEntry) => EntryInput),
  onSaved?: (tx: TransactionClient, before: DictionaryEntry, after: DictionaryEntry) => Promise<void>,
): Promise<void> {
  const recount = await withSession(user, async (tx) => {
    await tx.$queryRaw`SELECT id FROM "DictionaryEntry" WHERE id = ${id} FOR UPDATE`;
    const cur = await tx.dictionaryEntry.findUnique({ where: { id } });
    if (!cur) throw new DictionaryInputError("項目が見つかりません");
    const next = checkEntryInput(id, typeof input === "function" ? input(cur) : input);
    const { headword, patterns } = next;
    const clash = await tx.dictionaryEntry.findFirst({ where: { headword, id: { not: id } }, select: { id: true } });
    if (clash) throw new DictionaryInputError(`「${headword}」はほかの項目にあります`);
    const saved = await tx.dictionaryEntry.update({
      where: { id },
      data: { ...next, updatedById: user.id },
    });
    // 前の補説を消したときに①へ移った使用例が、新しく書いた別の補説に付かないようにする
    if (!cur.supplement && next.supplement) await tx.dictionaryExample.updateMany({ where: { entryId: id, senseId: SUPPLEMENT }, data: { senseId: null } });
    await onSaved?.(tx, cur, saved);
    return cur.patterns.join("\n") !== patterns.join("\n");
  });
  await logAudit({ actorId: user.id, action: "dictionary.save", targetType: "DictionaryEntry", targetId: id });
  if (recount) recountLater(id);
}

/** 付ける先が本当にあるかを確かめる。無ければ①(null)。別のタブで語釈を消したあとでも、使用例は失わない */
async function checkPlace(tx: TransactionClient, entryId: string, senseId: string | null): Promise<string | null> {
  if (!senseId) return null;
  const e = await tx.dictionaryEntry.findUnique({ where: { id: entryId }, select: { meaning: true, moreSenses: true, supplement: true } });
  return e && placeOf(senseId, { ...e, moreSenses: readSenses(e.moreSenses) });
}

/** 選んだ使用例を、ほかの語釈・補説に付け替える (null = ①) */
export async function placeExample(user: Actor, entryId: string, exampleId: string, senseId: string | null): Promise<void> {
  const count = await withClearance(user.clearance, async (tx) => {
    const place = await checkPlace(tx, entryId, senseId);
    if (place !== senseId) throw new DictionaryInputError("その語釈はもうありません。画面を開き直してください");
    return (await tx.dictionaryExample.updateMany({ where: { id: exampleId, entryId }, data: { senseId: place } })).count;
  });
  if (!count) throw new DictionaryInputError("その使用例はもう外れています");
}

/** 見つかった使用例を、選んだ使用例に入れる・外す。`senseId` は付ける先 (null = ①) */
export async function toggleExample(
  user: Actor,
  entryId: string,
  occ: { assetId: string; text: string; at: string | null; sec?: number | null; senseId?: string | null },
  on: boolean,
): Promise<void> {
  await withClearance(user.clearance, async (tx) => {
    if (on) {
      const senseId = await checkPlace(tx, entryId, occ.senseId ?? null);
      const last = await tx.dictionaryExample.aggregate({ where: { entryId }, _max: { sortOrder: true } });
      await tx.dictionaryExample.upsert({
        where: { entryId_assetId_text: { entryId, assetId: occ.assetId, text: occ.text } },
        create: {
          entryId,
          assetId: occ.assetId,
          text: occ.text,
          at: occ.at ? new Date(occ.at) : null,
          sec: occ.sec ?? null,
          senseId,
          sortOrder: (last._max.sortOrder ?? -1) + 1,
        },
        update: {},
      });
    } else {
      await tx.dictionaryExample.deleteMany({ where: { entryId, assetId: occ.assetId, text: occ.text } });
    }
  });
}

export interface ManualExampleInput {
  /** video: 動画の URL と時刻 / other: 出典の名前・日付・URL (任意)・ひとこと */
  type: "video" | "other";
  url: string | null;
  sec: number | null;
  /** YYYY-MM-DD (JST)。任意 */
  date: string | null;
  source: string;
  text: string;
  /** 付ける先 (null = ①) */
  senseId?: string | null;
}

/** 使用例を手で足す (Akashic の文に無いもの)。回数には入れない */
export async function addManualExample(user: Actor, entryId: string, input: ManualExampleInput): Promise<void> {
  let url: string | null;
  try {
    url = normalizeManualUrl(input.url, input.type);
  } catch (e) {
    throw new DictionaryInputError(e instanceof Error ? e.message : String(e));
  }
  if (input.type === "video") {
    if (!url) throw new DictionaryInputError("動画の URL を入れてください");
    if (input.sec == null || input.sec < 0) throw new DictionaryInputError("時刻 (m:ss) を入れてください");
  }
  const source = input.source.trim();
  if (input.type === "other" && !source) throw new DictionaryInputError("出典の名前を入れてください");
  const text = input.text.trim();
  if (!text) throw new DictionaryInputError(input.type === "video" ? "そこで言ったことを入れてください" : "ひとことを入れてください");
  const at = input.date ? new Date(`${input.date}T00:00:00+09:00`) : null;
  if (at && Number.isNaN(at.getTime())) throw new DictionaryInputError("日付が読めません");
  await withClearance(user.clearance, async (tx) => {
    const senseId = await checkPlace(tx, entryId, input.senseId ?? null);
    const last = await tx.dictionaryExample.aggregate({ where: { entryId }, _max: { sortOrder: true } });
    await tx.dictionaryExample.create({
      data: {
        senseId,
        entryId,
        assetId: null,
        manual: true,
        text,
        source: source || null,
        url,
        sec: input.type === "video" ? input.sec : null,
        at,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
      },
    });
  });
  await logAudit({ actorId: user.id, action: "dictionary.example.add", targetType: "DictionaryEntry", targetId: entryId });
}

/** 選んだ使用例を 1 つ外す (手で足したものも、見つかった文から選んだものも) */
export async function removeExample(user: Actor, entryId: string, exampleId: string): Promise<void> {
  await withClearance(user.clearance, (tx) => tx.dictionaryExample.deleteMany({ where: { id: exampleId, entryId } }));
}

/** 項目を消す。候補は「外した」に戻す (次の候補出しで出さない) */
export async function deleteEntry(user: Actor, id: string, confirm?: (current: DictionaryEntry) => void): Promise<void> {
  await withSession(user, async (tx) => {
    if (confirm) {
      // 確認カードで見た中身のままかを、行を握ってから確かめる (違えば confirm が投げる)
      await tx.$queryRaw`SELECT id FROM "DictionaryEntry" WHERE id = ${id} FOR UPDATE`;
      const cur = await tx.dictionaryEntry.findUnique({ where: { id } });
      if (!cur) throw new DictionaryInputError("項目が見つかりません");
      confirm(cur);
    }
    await tx.wordCandidate.updateMany({ where: { entryId: id }, data: { status: "dismissed", decidedById: user.id, decidedAt: new Date() } });
    await tx.dictionaryEntry.delete({ where: { id } });
  });
  await logAudit({ actorId: user.id, action: "dictionary.delete", targetType: "DictionaryEntry", targetId: id });
}

// ---------------------------------------------------------------------------
// サイト向け (API)
// ---------------------------------------------------------------------------

export interface PublicExample {
  kind: "blog" | "video" | "other";
  at: string | null;
  title: string;
  url: string | null;
  text: string;
  sec: number | null;
  manual: boolean;
}

export interface PublicEntry {
  shortId: string;
  headword: string;
  reading: string;
  kind: DictionaryKind | null;
  meaning: string;
  stats: {
    total: number;
    bySource: Partial<Record<"blog" | "talk", number>>;
    monthly: Record<string, number>;
    firstAt: string | null;
    lastAt: string | null;
  };
  /**
   * はじめて。トークならば日付と出どころだけ (文は出さない)。
   * 手で足した使用例 (video / other) の日付が数えた最初より前なら、そちらを返す
   */
  first: {
    at: string | null;
    source: "blog" | "talk" | "video" | "other";
    title: string | null;
    url: string | null;
    text: string | null;
    sec: number | null;
  } | null;
  /**
   * 人が選んだ使用例のうちブログ・動画・その他のもの (選んだ順)。トークのものは出さない。
   * 動画は `url` がその時刻から始まる URL (YouTube なら `&t=754s`) で、`sec` が秒。ブログ・その他は `sec: null`。
   * その他 (`other`) は手で足した出典 (ラジオ・雑誌など)。`title` が出典の名前、`url` は無いことがある。
   * `manual` は手で足した使用例 (回数には入っていない)
   */
  examples: PublicExample[];
  /** 品詞。書いていなければ null */
  partOfSpeech: string | null;
  /**
   * 語釈。①は `meaning` と同じ文。使用例は `examples` のものを、付けた先に分けたもの (トークのものは同じく落ちる)。
   * 意味がまだ空なら空の配列
   */
  senses: { text: string; examples: PublicExample[] }[];
  supplement: { text: string; examples: PublicExample[] } | null;
  readingUnconfirmed: boolean;
  /** 見出し語のほかに引ける言葉: 数える書き方のうちふつうの文字のもの + 検索だけに使う言葉 */
  aliases: string[];
  /** 記号・顔文字の読み上げ用の名前 */
  symbolName: string | null;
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
    for (const x of e.examples) if (x.assetId) assetIds.add(x.assetId);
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
    const manualFirst = earliestManual(e.firstAt, e.examples);
    const manualFirstDesc = manualFirst ? describeExample(manualFirst, sources) : null;
    const firstAt = manualFirst?.at ?? e.firstAt;
    // トーク (blog でも動画でもない、本人の文から選んだもの) は出さない。語釈・補説の使用例も、ここで落としたあとのものを分ける
    const shown = e.examples.flatMap((x): { senseId: string | null; example: PublicExample }[] => {
      const d = describeExample(x, sources);
      if (d.kind === "talk") return [];
      return [{ senseId: x.senseId, example: { kind: d.kind, at: x.at?.toISOString() ?? null, title: d.title, url: d.url, text: x.text, sec: d.sec, manual: d.manual } }];
    });
    const layout = layoutSenses({ ...e, moreSenses: readSenses(e.moreSenses) }, shown, (x) => x.senseId);
    const plain = (s: { text: string; examples: typeof shown }) => ({ text: s.text, examples: s.examples.map((x) => x.example) });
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
        firstAt: firstAt?.toISOString() ?? null,
        lastAt: s.lastAt,
      },
      first:
        manualFirst && manualFirstDesc && manualFirstDesc.kind !== "talk" && manualFirstDesc.kind !== "blog"
          ? {
              at: manualFirst.at!.toISOString(),
              source: manualFirstDesc.kind,
              title: manualFirstDesc.title || null,
              url: manualFirstDesc.url,
              text: manualFirst.text,
              sec: manualFirstDesc.sec,
            }
          : e.firstAt
            ? {
                at: e.firstAt.toISOString(),
                source: firstIsBlog ? "blog" : "talk",
                title: firstIsBlog ? (first?.title ?? null) : null,
                url: firstIsBlog && e.firstAssetId ? (sources.get(e.firstAssetId)?.blog ?? null) : null,
                text: firstIsBlog ? (first?.text ?? null) : null,
                sec: null,
              }
            : null,
      examples: shown.map((x) => x.example),
      partOfSpeech: e.partOfSpeech,
      senses: layout.senses.map(plain),
      supplement: layout.supplement && plain(layout.supplement),
      readingUnconfirmed: e.readingUnconfirmed,
      aliases: lookupWords(e),
      symbolName: e.symbolName,
      related: e.relatedIds.map((id) => shortIdOf.get(id)).filter((x): x is string => !!x),
      articles: e.articleIds.map((id) => articleOf.get(id)).filter((a): a is NonNullable<typeof a> => !!a).map(({ shortId, title }) => ({ shortId, title })),
    };
  });
}
