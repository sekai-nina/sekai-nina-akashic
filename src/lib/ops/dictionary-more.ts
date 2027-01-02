import { createHash } from "node:crypto";
import * as z from "zod";
import type { DictionaryEntry, DictionaryExample, Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { findCaptionsIn, getEntry, readStats, recountLater, saveEntry, type ChosenExample, type EntryInput } from "@/lib/domain/dictionary";
import { normalizeManualUrl } from "@/lib/dictionary/manual";
import { DICTIONARY_SOURCE_LABELS as SOURCE_LABEL, escapeRegExp } from "@/lib/dictionary/text";
import { placeOf, readSenses, senseMark, SUPPLEMENT, type SenseFields } from "@/lib/dictionary/senses";
import { normalizeText, toJstDateOnly } from "@/lib/utils";
import { formatTime } from "@/lib/video/watch";
import { assertSeen, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type OpContext } from "./define";
import { applyGiven, changeRows, countLine, EXTRA, extraOf, fieldsOf, findEntry, guarded, kindName, lockEntry, sameFields, wordHref, written } from "./dictionary";
import { saidUrl } from "./picked";
import { assertNoCopy } from "./copy";
import { audit, WRITERS } from "./write";

/**
 * 辞典の残り (docs/fitan-pane-design.md の 16): 候補の「あとで・外す」、使用例を選ぶ、見出し語・数え方・関連。
 *
 * - サイトに出ていない項目は聞かずに変えて、戻せる。**サイトに出ている項目は確認カード** (押したあとも戻せる)
 * - **トークから選んだ使用例は、サイトには出ない** (`listPublicEntries` が落とす)。カードにもそう書く
 */
const KIND_LABEL: Record<ChosenExample["kind"], string> = { blog: "ブログ", video: "動画", talk: "トーク（サイトには出ない）", other: "そのほか" };
const FOUND_SHOWN = 24;
/** 数える書き方 (正規表現) を、画面に出すふつうの文字に戻す */
const plain = (p: string) => p.replace(/\\(.)/g, "$1");

/** 使用例を付ける先。AI には語釈の番号で見せる */
const PLACE = z.string().regex(/^(?:[1-9]\d?|supplement)$/).describe("付ける先。語釈の番号 (1=①) か supplement (補説)");
const sensesOf = (e: DictionaryEntry): SenseFields => ({ meaning: e.meaning, moreSenses: readSenses(e.moreSenses), supplement: e.supplement });
/** 番号 → 保存する印。①は null */
function placeFor(e: DictionaryEntry, to: string): string | null {
  if (to === "1") return null;
  const f = sensesOf(e);
  const id = to === SUPPLEMENT ? SUPPLEMENT : f.moreSenses[Number(to) - 2]?.id;
  if (!id || placeOf(id, f) !== id) throw new OpError(to === SUPPLEMENT ? "この項目には、まだ補説がありません" : `この項目に ${senseMark(Number(to))} の語釈はありません`);
  return id;
}
/** 保存した印 → 番号 */
function numberOf(e: SenseFields, senseId: string | null): string {
  const p = placeOf(senseId, e);
  return p === null ? "1" : p === SUPPLEMENT ? SUPPLEMENT : String(e.moreSenses.findIndex((s) => s.id === p) + 2);
}
const placeName = (to: string) => (to === SUPPLEMENT ? "補説" : senseMark(Number(to)));

/** 見つかった使用例の番号。数え直しで並びが変わっても同じものを指すように、素材と文から作る */
const keyOf = (o: { assetId: string; text: string }) => `u${createHash("sha256").update(`${o.assetId}\n${o.text}`).digest("hex").slice(0, 12)}`;

// ---------- 読む ----------

export const readWordOp = defineOp({
  name: "dictionary.read",
  tool: "read_dictionary_word",
  label: "辞典の項目を読む",
  risk: "read",
  roles: WRITERS,
  area: "word",
  step: "辞典の項目を読んでいます",
  description:
    "辞典の項目 1 つの全部を返す: 意味 (語釈の①は meaning、②以降は senses)、選んだ使用例 (chosen。at は付いている語釈の番号)、まだ選んでいない見つかった使用例 (found。key で選ぶ)、数え方、関連する言葉・記事。found は新しい順に 24 件ずつで、page で続きを読む。talk の使用例は選んでもサイトに出ない。",
  input: z.object({ id: ID, page: z.number().int().min(1).max(20).default(1) }),
  async run({ user, seen }, i) {
    const e = await getEntry(user.clearance, i.id);
    if (!e) throw new OpError("その辞典の項目は見つかりません");
    seen.words.set(e.id, { title: e.headword });
    const picked = new Set(e.examples.map((x) => `${x.assetId}\n${x.text}`));
    const found = e.stats.occurrences.filter((o) => !picked.has(`${o.assetId}\n${o.text}`)).reverse();
    const shown = found.slice((i.page - 1) * FOUND_SHOWN, i.page * FOUND_SHOWN);
    const articles = e.articleIds.length ? await withSession(user, (tx) => tx.article.findMany({ where: { id: { in: e.articleIds } }, select: { shortId: true, title: true } })) : [];
    for (const a of articles) seen.articles.set(a.shortId, { title: a.title });
    const related = e.others.filter((o) => e.relatedIds.includes(o.id));
    for (const r of related) seen.words.set(r.id, { title: r.headword });
    return {
      id: e.id, word: e.headword, reading: e.reading, kind: kindName(e.kind), meaning: e.meaning, ...extraOf(e), onSite: e.published, used: countLine({ stats: e.stats as object as Prisma.JsonValue, firstAt: e.firstAt }),
      countAs: e.patterns, related: related.map((r) => ({ id: r.id, word: r.headword })), articles,
      chosen: e.examples.map((x) => ({ exampleId: x.id, at: numberOf(e, x.senseId), from: KIND_LABEL[x.kind], date: toJstDateOnly(x.at ? new Date(x.at) : null), title: x.title, text: x.text.slice(0, 160) })),
      found: { total: found.length, page: i.page, items: shown.map((o) => ({ key: keyOf(o), from: SOURCE_LABEL[o.src], date: toJstDateOnly(o.at ? new Date(o.at) : null), title: o.title, text: o.text.slice(0, 160) })) },
    };
  },
});

const STATUS = { pending: "候補", later: "あとで", dismissed: "外した" } as const;

export const listWordCandidatesOp = defineOp({
  name: "dictionary.candidates",
  tool: "list_dictionary_candidates",
  label: "辞典の候補を見る",
  risk: "read",
  roles: WRITERS,
  area: "word",
  step: "辞典の候補を見ています",
  description: "週 1 回自動で出る、辞典に入れる言葉の候補を、上から 40 件返す。status: pending=まだ決めていない・later=あとで・dismissed=外した。候補を辞典に入れるのは add_dictionary_word。",
  input: z.object({ status: z.enum(["pending", "later", "dismissed"]).default("pending") }),
  async run({ user }, i) {
    const [total, rows] = await withSession(user, async (tx) => [
      await tx.wordCandidate.count({ where: { status: i.status } }),
      await tx.wordCandidate.findMany({ where: { status: i.status }, orderBy: i.status === "pending" ? { score: "desc" } : { decidedAt: "desc" }, take: 40, select: { term: true, count: true, firstAt: true } }),
    ]);
    return { status: STATUS[i.status], total, items: rows.map((r) => ({ word: r.term, count: r.count, first: toJstDateOnly(r.firstAt) })) };
  },
});

// ---------- 候補 ----------

const CandidateSaved = z.object({ status: z.string(), rows: z.array(z.object({ id: z.string(), status: z.enum(["pending", "later", "adopted", "dismissed"]), decidedById: z.string().nullable(), decidedAt: z.string().nullable() })) });
const TERMS = z.object({ words: z.array(z.string().trim().min(1).max(60)).min(1).max(50).transform((w) => [...new Set(w)]), status: z.enum(["pending", "later", "dismissed"]) });

async function findCandidates(tx: TransactionClient, i: z.output<typeof TERMS>) {
  const rows = await tx.wordCandidate.findMany({ where: { term: { in: i.words } }, orderBy: { id: "asc" } });
  const missing = i.words.filter((w) => !rows.some((r) => r.term === w));
  if (missing.length) throw new OpError(`候補にありません: ${missing.join("、")}`);
  const adopted = rows.filter((r) => r.status === "adopted");
  if (adopted.length) throw new OpError(`もう辞典に入っています: ${adopted.map((r) => r.term).join("、")}`);
  const change = rows.filter((r) => r.status !== i.status);
  if (!change.length) throw new OpError(`もう「${STATUS[i.status]}」になっています`);
  return change;
}

export const setCandidatesOp = defineOp({
  name: "dictionary.setCandidates",
  tool: "set_dictionary_candidates",
  label: "辞典の候補を「あとで」「外す」にする",
  risk: "undoable",
  roles: WRITERS,
  intents: ["remove", "mark"],
  about: "word",
  area: "word",
  step: "辞典の候補を分けています",
  description: "辞典の候補の言葉を、あとで (later)・外す (dismissed)・候補に戻す (pending) にする。頼んだ人が言った言葉だけ。どれを外すかを自分で決めない。",
  input: TERMS,
  count: (i) => i.words.length,
  async bulk(ctx, i): Promise<CardDraft> {
    const rows = await withSession(ctx.user, (tx) => findCandidates(tx, i));
    return { title: `候補 ${rows.length} 語を「${STATUS[i.status]}」にしますか？`, button: `${rows.length} 語変える`, rows: [{ label: "言葉", lines: titleLines(rows.map((r) => r.term), 50), strong: true }], note: "押したあとも「元に戻す」で戻せます。", href: "/dictionary", state: { rows: rows.map((r) => [r.id, r.status]) } };
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      const rows = await findCandidates(tx, i);
      await tx.wordCandidate.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: i.status, decidedById: i.status === "pending" ? null : ctx.user.id, decidedAt: i.status === "pending" ? null : new Date() } });
      await ctx.record(tx, {
        summary: `辞典の候補${rows.length === 1 ? `「${rows[0].term}」` : ` ${rows.length} 語`}を「${STATUS[i.status]}」にしました`,
        href: "/dictionary",
        count: rows.length,
        after: { status: i.status, rows: rows.map((r) => ({ id: r.id, status: r.status, decidedById: r.decidedById, decidedAt: r.decidedAt?.toISOString() ?? null })) },
      });
      return { ok: true, changed: rows.map((r) => r.term) };
    });
  },
  async undo(tx, _user, saved) {
    const s = CandidateSaved.parse(saved.after);
    for (const r of s.rows) {
      const { count } = await tx.wordCandidate.updateMany({ where: { id: r.id, status: s.status as "pending" }, data: { status: r.status, decidedById: r.decidedById, decidedAt: r.decidedAt ? new Date(r.decidedAt) : null } });
      if (!count) throw new OpError("そのあとで変えた候補があるので戻せません");
    }
  },
});

// ---------- 使用例 ----------

const EXAMPLES = z
  .object({
    id: ID,
    add: z.array(z.string().max(20)).max(20).default([]).describe("read_dictionary_word の found の key"),
    captions: z.array(z.object({ assetId: ID, sec: z.number().int().min(0) })).max(5).default([]).describe("search_captions の結果の動画と秒"),
    manual: z
      .object({
        type: z.enum(["video", "other"]).describe("video=動画の URL と時刻、other=ラジオ・雑誌など"),
        url: z.string().max(500).optional(),
        sec: z.number().int().min(0).max(86_400).optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        source: z.string().trim().max(200).default("").describe("動画の題名、番組・雑誌の名前"),
        text: z.string().trim().min(1).max(500).describe("そこで言ったこと"),
      })
      .optional(),
    remove: z.array(ID).max(20).default([]).describe("chosen の exampleId"),
    to: PLACE.default("1"),
    move: z.array(z.object({ exampleId: ID, to: PLACE })).max(20).default([]).describe("もう選んである使用例を、ほかの語釈・補説に付け替える"),
  })
  .refine((i) => i.add.length + i.captions.length + i.remove.length + i.move.length > 0 || !!i.manual, "入れるか外す使用例を渡してください");
type Examples = z.output<typeof EXAMPLES>;
type NewExample = Pick<Prisma.DictionaryExampleCreateManyInput, "assetId" | "text" | "at" | "sec" | "manual" | "source" | "url" | "senseId">;

const flat = (s: string) => normalizeText(s.normalize("NFKC")).replace(/[\s「」『』、。]/g, "");

/** 入れる使用例の中身。文は、本人の文・字幕・頼んだ人の文からだけ取る (AI には書かせない) */
async function newExamples(ctx: OpContext, e: DictionaryEntry, i: Examples): Promise<(NewExample & { label: string })[]> {
  const occurrences = new Map(readStats(e.stats).occurrences.map((o) => [keyOf(o), o]));
  const unknown = i.add.filter((k) => !occurrences.has(k));
  if (unknown.length) throw new OpError("見つかった使用例にない key があります。read_dictionary_word で読み直してください");
  const out: (NewExample & { label: string })[] = i.add.map((k) => {
    const o = occurrences.get(k)!;
    return { assetId: o.assetId, text: o.text, at: o.at ? new Date(o.at) : null, sec: null, label: `${SOURCE_LABEL[o.src]}${o.src === "blog" ? "" : "（サイトには出ない）"}: ${o.text}` };
  });
  if (i.captions.length) {
    assertSeen(ctx, "assets", i.captions.map((c) => c.assetId));
    const hits = await findCaptionsIn(ctx.user.clearance, i.captions.map((c) => c.assetId), [e.headword, ...e.patterns.map(plain)]);
    for (const c of i.captions) {
      const h = hits.find((x) => x.assetId === c.assetId && Math.abs(x.sec - c.sec) <= 2);
      if (!h) throw new OpError(`その動画の ${formatTime(c.sec)} の字幕に「${e.headword}」がありません。search_captions でこの言葉を探し直してください`);
      out.push({ assetId: h.assetId, text: h.text, at: h.at ? new Date(h.at) : null, sec: Math.floor(h.sec), label: `動画「${h.title}」${formatTime(h.sec)}: ${h.text}` });
    }
  }
  if (i.manual) {
    const m = i.manual;
    if (!ctx.confirmed) {
      if (!flat(ctx.said).includes(flat(m.text))) throw new OpError("手で足す使用例の文は、頼んだ人が書いたとおりの文だけです。何と言ったのかを聞いてください");
      if (m.url && !saidUrl(ctx.said, m.url)) throw new OpError("頼んだ人が書いた URL だけを使えます");
      if (m.source && !flat(ctx.said).includes(flat(m.source))) throw new OpError("出典の名前は、頼んだ人が書いたとおりの名前だけです。分からなければ聞いてください");
      // 日付はサイトの「はじめて」にも使う
      const numbers = new Set((ctx.said.normalize("NFKC").match(/\d+/g) ?? []).map(Number));
      if (m.date && !m.date.split("-").every((n) => numbers.has(Number(n)))) throw new OpError("頼んだ人が言っていない日付です。年月日を聞くか、date を省いてください");
    }
    if (m.type === "video" && (!m.url || m.sec === undefined)) throw new OpError("動画の URL と時刻を聞いてください");
    if (m.type === "other" && !m.source) throw new OpError("番組・雑誌など、出典の名前を聞いてください");
    let url: string | null;
    try {
      url = normalizeManualUrl(m.url ?? null, m.type);
    } catch (err) {
      throw new OpError(err instanceof Error ? err.message : "URL が読めません");
    }
    out.push({ assetId: null, manual: true, text: m.text, source: m.source || null, url, sec: m.type === "video" ? m.sec! : null, at: m.date ? new Date(`${m.date}T00:00:00+09:00`) : null, label: `${m.source || "動画"}${m.sec !== undefined ? ` ${formatTime(m.sec)}` : ""}${m.date ? `（${m.date}）` : ""}: ${m.text}${url ? ` ${url}` : ""}` });
  }
  // 同じ文を 2 回渡されても 1 つだけ入れる
  return out.filter((a, n) => out.findIndex((b) => b.assetId === a.assetId && b.text === a.text) === n);
}

async function planExamples(ctx: OpContext, tx: TransactionClient, e: DictionaryEntry, i: Examples, fresh: (NewExample & { label: string })[]) {
  const now = await tx.dictionaryExample.findMany({ where: { entryId: e.id }, orderBy: { sortOrder: "asc" } });
  const gone = now.filter((x) => i.remove.includes(x.id));
  if (gone.length !== i.remove.length) throw new OpError("もう外れている使用例があります。read_dictionary_word で読み直してください");
  const add = fresh.filter((f) => !now.some((x) => x.assetId === (f.assetId ?? null) && x.text === f.text));
  const senseId = placeFor(e, i.to);
  const moved = i.move.flatMap((m) => {
    const x = now.find((n) => n.id === m.exampleId);
    if (!x || gone.includes(x)) throw new OpError("付け替える使用例が、選んだ使用例にありません。read_dictionary_word で読み直してください");
    const to = placeFor(e, m.to);
    return placeOf(x.senseId, sensesOf(e)) === to ? [] : [{ id: x.id, text: x.text, name: placeName(m.to), from: x.senseId, to }];
  });
  if (!add.length && !gone.length && !moved.length) throw new OpError(i.move.length ? "もう、そこに付いています" : "もう、その使用例を選んであります");
  return { now, gone, add: add.map((a) => ({ ...a, senseId })), moved };
}

export const chooseExamplesOp = defineOp({
  name: "dictionary.examples",
  tool: "change_dictionary_examples",
  label: "辞典の使用例を選ぶ・外す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add", "remove", "edit"],
  about: "word",
  area: "word",
  step: "辞典の使用例を直しています",
  description:
    "辞典の項目の使用例を入れる・外す。本人の文なら read_dictionary_word の key、動画の字幕なら search_captions で見つけた動画と秒を渡す。ラジオ・雑誌など Akashic に無いものは、頼んだ人が書いた文・出典・URL をそのまま manual に入れる。" +
    "サイトに出ている項目なら確認カードが出る。「いいのを選んで」と任されたら、意味がよく分かる短い文を 3 つまで選ぶ。",
  input: EXAMPLES,
  count: (i) => i.add.length + i.captions.length + i.remove.length + i.move.length + (i.manual ? 1 : 0),
  async bulk(ctx, i): Promise<CardDraft> {
    const e = await findEntry(ctx, i.id);
    const fresh = await newExamples(ctx, e, i);
    const { gone, add, moved } = await withSession(ctx.user, (tx) => planExamples(ctx, tx, e, i, fresh));
    return {
      title: e.published ? "サイトに出ている項目の使用例を変えますか？" : "使用例を変えますか？",
      button: "変える",
      rows: [
        { label: "言葉", lines: [e.headword], strong: true },
        ...(add.length ? [{ label: i.to === "1" ? "入れる" : `入れる（${placeName(i.to)}）`, lines: titleLines(add.map((a) => a.label.slice(0, 200)), 20) }] : []),
        ...(gone.length ? [{ label: "外す", lines: titleLines(gone.map((g) => g.text.slice(0, 200)), 20) }] : []),
        ...(moved.length ? [{ label: "付け替える", lines: titleLines(moved.map((m) => `${m.name} へ: ${m.text.slice(0, 200)}`), 20) }] : []),
      ],
      note: e.published ? "トークの使用例は、選んでもサイトには出ません。押したあとも「元に戻す」で戻せます。" : "押したあとも「元に戻す」で戻せます。",
      href: wordHref(e.id),
      state: { published: e.published, to: add.map((a) => a.senseId), gone: gone.map((g) => g.id), moved: moved.map((m) => [m.id, m.from, m.to]) },
      exposes: e.published,
    };
  },
  async run(ctx, i) {
    const e = await findEntry(ctx, i.id);
    if (e.published && !ctx.confirmed) throw new NeedsConfirm();
    const fresh = await newExamples(ctx, e, i);
    return withSession(ctx.user, async (tx) => {
      const cur = await lockEntry(tx, i.id);
      if (cur.published && !ctx.confirmed) throw new NeedsConfirm();
      const { now, gone, add, moved } = await planExamples(ctx, tx, cur, i, fresh);
      await tx.dictionaryExample.deleteMany({ where: { id: { in: gone.map((g) => g.id) } } });
      const from = Math.max(-1, ...now.map((x) => x.sortOrder)) + 1;
      const added = await tx.dictionaryExample.createManyAndReturn({ data: add.map(({ label: _, ...a }, n) => ({ ...a, entryId: cur.id, sortOrder: from + n })), select: { id: true } });
      for (const to of new Set(moved.map((m) => m.to))) await tx.dictionaryExample.updateMany({ where: { id: { in: moved.filter((m) => m.to === to).map((m) => m.id) } }, data: { senseId: to } });
      await ctx.record(tx, {
        summary: `辞典の「${cur.headword}」の使用例を${[added.length ? `${added.length} 件入れ` : "", gone.length ? `${gone.length} 件外し` : "", moved.length ? `${moved.length} 件付け替え` : ""].filter(Boolean).join("、")}ました${cur.published ? "\n次にサイトが作り直されたときに出ます" : ""}`,
        href: wordHref(cur.id),
        count: added.length + gone.length + moved.length,
        before: { gone, moved: moved.map(({ id, from, to }) => ({ id, from, to })) },
        after: { entryId: cur.id, added: added.map((a) => a.id), published: cur.published },
      });
      await audit(tx, ctx, "dictionary.examples", "DictionaryEntry", cur.id, { added: added.length, removed: gone.length, moved: moved.length });
      return { ok: true, added: added.length, removed: gone.length, moved: moved.length };
    });
  },
  async undo(tx, _user, saved) {
    // moved は、付け替えができる前の記録には無い
    const { gone, moved = [] } = saved.before as { gone: (Omit<DictionaryExample, "at" | "createdAt"> & { at: string | null; createdAt: string })[]; moved?: { id: string; from: string | null; to: string | null }[] };
    const { entryId, added, published } = saved.after as { entryId: string; added: string[]; published: boolean };
    const now = await lockEntry(tx, entryId);
    if (now.published && !published) throw new OpError("そのあとでサイトに出しているので、ここからは戻せません。もう一度頼んでください");
    const { count } = await tx.dictionaryExample.deleteMany({ where: { id: { in: added }, entryId } });
    if (count !== added.length) throw new OpError("入れた使用例が、もう外されているので戻せません");
    for (const m of moved) {
      const back = await tx.dictionaryExample.updateMany({ where: { id: m.id, entryId, senseId: m.to }, data: { senseId: m.from } });
      if (!back.count) throw new OpError("付け替えた使用例が、もう外されているか動かされているので戻せません");
    }
    await tx.dictionaryExample.createMany({ data: gone, skipDuplicates: true });
  },
});

// ---------- 見出し語・数え方・関連 ----------

const SHAPE = z
  .object({
    id: ID,
    word: z.string().trim().min(1).max(40).optional().describe("新しい見出し語"),
    countAs: z.array(z.string().trim().min(1).max(40)).min(1).max(20).optional().describe("数える書き方の全部 (ふつうの文字で)。今の数え方と入れ替わる"),
    addRelated: z.array(ID).max(10).default([]).describe("関連に足す辞典の項目の id"),
    removeRelated: z.array(ID).max(10).default([]),
    addArticles: z.array(ID).max(10).default([]).describe("関連に足す記事の shortId"),
    removeArticles: z.array(ID).max(10).default([]),
    ...EXTRA,
  })
  .refine((i) => Object.keys(EXTRA).some((k) => i[k as keyof typeof EXTRA] !== undefined) || i.word !== undefined || i.countAs !== undefined || i.addRelated.length + i.removeRelated.length + i.addArticles.length + i.removeArticles.length > 0, "直す所を入れてください");

/** 直したあとの値を、行を握ってからも作れる形で返す */
async function shaped(ctx: OpContext, e: DictionaryEntry, i: z.output<typeof SHAPE>) {
  assertSeen(ctx, "words", [i.id, ...i.addRelated, ...i.removeRelated]);
  assertSeen(ctx, "articles", [...i.addArticles, ...i.removeArticles]);
  if (i.word && !ctx.confirmed && !flat(ctx.said).includes(flat(i.word))) throw new OpError("見出し語は、頼んだ人が言ったとおりの言葉だけです");
  // 数える書き方もサイトの検索の言葉として出る。前からある言葉は、入れ替えで渡し直されただけなので見ない
  const old = new Set([...e.patterns.map(plain), ...e.patterns, ...e.aliases]);
  const added = (list: string[] | undefined) => (list ?? []).filter((w) => !old.has(w));
  await assertNoCopy(ctx, "語釈・補説・書き方", written({ ...i, searchWords: [...added(i.searchWords), ...added(i.countAs)] }));
  const wordIds = [...i.addRelated, ...i.removeRelated];
  const shortIds = [...i.addArticles, ...i.removeArticles];
  const [words, articles] = await withSession(ctx.user, async (tx) => [
    await tx.dictionaryEntry.findMany({ where: { id: { in: wordIds } }, select: { id: true, headword: true } }),
    await tx.article.findMany({ where: { shortId: { in: shortIds } }, select: { id: true, shortId: true, title: true } }),
  ]);
  if (i.addRelated.some((id) => !words.some((w) => w.id === id)) || i.addArticles.some((s) => !articles.some((a) => a.shortId === s))) throw new OpError("関連に足す言葉か記事が、もうありません");
  const idsOf = (list: string[]) => articles.filter((a) => list.includes(a.shortId)).map((a) => a.id);
  const next = (cur: DictionaryEntry): EntryInput => {
    const before = fieldsOf(cur);
    // 今の書き方は正規表現のことがある。渡し直されたものは、そのまま残す
    const patterns = i.countAs ? [...new Set(i.countAs.map((c) => before.patterns.find((p) => p === c || plain(p) === c) ?? escapeRegExp(c)))] : before.patterns;
    const { senses, partOfSpeech, supplement, readingUnconfirmed, symbolName, searchWords } = i;
    const extra = Object.fromEntries(Object.entries({ senses, partOfSpeech, supplement, readingUnconfirmed, symbolName, searchWords }).filter(([, v]) => v !== undefined));
    const after = {
      // 検索だけに使う言葉は、新しい見出し語と比べて重なりを落とす (前の見出し語は残せる)
      ...applyGiven({ ...before, headword: i.word ?? before.headword }, extra),
      headword: i.word ?? before.headword,
      // 見出し語だけを変えたら、前の見出し語の数え方は残し、新しい書き方を足す
      patterns: i.word && !i.countAs && !patterns.includes(escapeRegExp(i.word)) ? [...patterns, escapeRegExp(i.word)] : patterns,
      relatedIds: [...new Set([...before.relatedIds.filter((x) => !i.removeRelated.includes(x)), ...i.addRelated.filter((x) => x !== cur.id)])],
      articleIds: [...new Set([...before.articleIds.filter((x) => !idsOf(i.removeArticles).includes(x)), ...idsOf(i.addArticles)])],
    };
    if (sameFields(before, after)) throw new OpError(`「${before.headword}」は、もうその内容です`);
    return after;
  };
  const rowsOf = (cur: DictionaryEntry) => {
    const [a, b] = [fieldsOf(cur), next(cur)];
    const names = (ids: string[], list: { id: string; name: string }[]) => list.filter((x) => ids.includes(x.id)).map((x) => x.name);
    const w = words.map((x) => ({ id: x.id, name: x.headword }));
    const r = articles.map((x) => ({ id: x.id, name: `「${x.title}」` }));
    const diff = (label: string, x: string[], y: string[], list: { id: string; name: string }[]) => {
      const [plus, minus] = [names(y.filter((v) => !x.includes(v)), list), names(x.filter((v) => !y.includes(v)), list)];
      return plus.length + minus.length ? [{ label, lines: [...(plus.length ? [`足す: ${plus.join("、")}`] : []), ...(minus.length ? [`外す: ${minus.join("、")}`] : [])] }] : [];
    };
    return [
      ...(a.headword !== b.headword ? [{ label: "見出し語", lines: [`${a.headword} → ${b.headword}`] }] : []),
      ...changeRows(a, b),
      ...(a.patterns.join() !== b.patterns.join() ? [{ label: "数える書き方", lines: [`今: ${a.patterns.map(plain).join("、")}`, `あと: ${b.patterns.map(plain).join("、")}`] }] : []),
      ...diff("関連する言葉", a.relatedIds, b.relatedIds, w),
      ...diff("関連する記事", a.articleIds, b.articleIds, r),
    ];
  };
  return { next, rowsOf };
}

export const shapeWordOp = defineOp({
  name: "dictionary.shape",
  tool: "edit_dictionary_links",
  label: "辞典の②の語釈・見出し語・関連などを直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "add", "remove", "tag"],
  about: "word",
  area: "word",
  step: "辞典の項目を直しています",
  description:
    "辞典の項目の②以降の語釈・品詞・補説・読み未確認の印・検索だけに使う言葉・記号の読み上げ用の名前と、見出し語・数える書き方・関連する言葉と記事を直す。文は頼んだ人が言ったことをもとに短く書き、頼まれていない説明は足さない。渡した所だけが変わる。先に read_dictionary_word で今の中身を読む。countAs は入れ替えなので、「〜も数えて」なら今の書き方も、読んだとおりに入れる。サイトに出ている項目なら確認カードが出る。意味 (①)・読み・種類は edit_dictionary_word。",
  input: SHAPE,
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const e = await findEntry(ctx, i.id);
    const { rowsOf } = await shaped(ctx, e, i);
    return {
      title: e.published ? "サイトに出ている項目を直しますか？" : "辞典の項目を直しますか？",
      button: "直す",
      rows: [{ label: "言葉", lines: [e.headword], strong: true }, ...rowsOf(e)],
      note: `${e.published ? "サイトの辞典が変わります。" : ""}押したあとも「元に戻す」で戻せます。`,
      href: wordHref(e.id),
      state: { fields: fieldsOf(e) },
      exposes: e.published,
    };
  },
  async run(ctx, i) {
    const e = await findEntry(ctx, i.id);
    if (e.published && !ctx.confirmed) throw new NeedsConfirm();
    const { next, rowsOf } = await shaped(ctx, e, i);
    await guarded(() =>
      saveEntry(
        ctx.user,
        i.id,
        (cur) => {
          if (cur.published && !ctx.confirmed) throw new NeedsConfirm();
          return next(cur);
        },
        (tx, before, after) =>
          ctx.record(tx, {
            summary: [`辞典の「${after.headword}」を直しました`, ...rowsOf(before).map((r) => `${r.label}: ${r.lines.join(" ・ ")}`)].join("\n"),
            href: wordHref(after.id),
            count: 1,
            before: { fields: fieldsOf(before) },
            after: { entryId: after.id, fields: fieldsOf(after), published: after.published },
          }),
      ),
    );
    return { ok: true, id: i.id, onSite: e.published };
  },
  undoExposes: (user, saved) => withSession(user, async (tx) => (await tx.dictionaryEntry.count({ where: { id: (saved.after as { entryId: string }).entryId, published: true } })) > 0),
  async undo(tx, user, saved) {
    const { fields } = saved.before as { fields: EntryInput };
    const s = saved.after as { entryId: string; fields: EntryInput; published: boolean };
    const now = await lockEntry(tx, s.entryId);
    if (!sameFields(fieldsOf(now), s.fields)) throw new OpError("直したあとで項目が書き換えられているので戻せません。辞典の画面で直してください");
    if (await tx.dictionaryEntry.count({ where: { headword: fields.headword, id: { not: s.entryId } } })) throw new OpError(`「${fields.headword}」がほかの項目に使われているので戻せません`);
    await tx.dictionaryEntry.update({ where: { id: s.entryId }, data: { ...fields, updatedById: user.id } });
  },
  async afterUndo(saved) {
    const { fields } = saved.before as { fields: EntryInput };
    const s = saved.after as { entryId: string; fields: EntryInput };
    if (JSON.stringify(fields.patterns) !== JSON.stringify(s.fields.patterns)) recountLater(s.entryId);
  },
});
