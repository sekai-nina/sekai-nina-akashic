import { randomUUID } from "node:crypto";
import * as z from "zod";
import type { DictionaryEntry, DictionaryKind, Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { addTerm, checkEntryInput, deleteEntry, DictionaryInputError, MAX_TERM_LENGTH, readStats, saveEntry, type EntryInput } from "@/lib/domain/dictionary";
import { readSenses, senseMark } from "@/lib/dictionary/senses";
import { DICTIONARY_KIND_LABELS, dictionaryKindLabel, toJstDateOnly } from "@/lib/utils";
import { assertNoCopy } from "./copy";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, type CardDraft, type CardResult, type OpContext } from "./define";
import { SITE_GONE } from "./site";

/**
 * 坂井新奈辞典 (docs/nina-dictionary-design.md)。
 *
 * サイトに出ていない項目を足す・直すのは、すぐ戻せるので聞かずにする。**サイトに出ている項目を直す・出す・下げる・消すは
 * 確認カード。** 本人の文に 0 回の言葉も足せる (回数は見せるだけで、登録を止めない)。
 */
const WRITERS = ["admin", "member"] as const;
const KINDS = Object.keys(DICTIONARY_KIND_LABELS) as [DictionaryKind, ...DictionaryKind[]];
const KIND_NOTE = KINDS.map((k) => `${k}=${DICTIONARY_KIND_LABELS[k]}`).join("・");
/** 直すときだけ、AI が「種類なし」を頼む値。DB では null */
const NO_KIND = "none";
export const kindName = (kind: DictionaryKind | null) => dictionaryKindLabel(kind) ?? "種類なし";
const href = (id: string) => `/dictionary/${id}`;
export { href as wordHref };

const MEANING = z.string().trim().max(2_000);
const READING = z.string().trim().max(200);
const MEANING_NOTE = "meaning は頼んだ人が言ったことをもとに短く書く。頼まれていない説明は足さない。トーク (有料のメッセージ) の文を写さない。reading はひらがな。";

/**
 * 辞典らしく組むための欄 (13)。書いていない項目はどれも空。
 * 受けるのは辞典の話のときだけ渡す `dictionary.shape`。いつも渡す add / edit に足すと、道具の定義が重くなる
 */
export const EXTRA = {
  partOfSpeech: z.string().trim().max(40).optional().describe("品詞 (感動詞・名詞・連語など。分からなければ「品詞未詳」)。空文字で消す"),
  senses: z
    .array(z.object({ no: z.number().int().min(2).max(20), text: MEANING }))
    .max(19)
    .optional()
    .describe("②以降の語釈。①は meaning。no は語釈の番号で、今ある番号なら直し、今の最後の次の番号なら足し、text が空文字なら消す"),
  supplement: MEANING.optional().describe("補説 (語源など)。空文字で消す"),
  readingUnconfirmed: z.boolean().optional().describe("読みが未確認の印"),
  symbolName: z.string().trim().max(60).optional().describe("記号・顔文字を読み上げるときの名前。空文字で消す"),
  searchWords: z.array(z.string().trim().min(1).max(40)).max(50).optional().describe("検索だけに使う言葉 (回数には数えない) の全部。今のものと入れ替わる"),
};
type Extra = z.output<z.ZodObject<typeof EXTRA>>;
type Given = Extra & Partial<Pick<EntryInput, "reading" | "meaning">> & { kind?: DictionaryKind | typeof NO_KIND };

const ENTRY_KEYS = [
  "headword", "reading", "kind", "meaning", "patterns", "published", "relatedIds", "articleIds",
  "readingUnconfirmed", "partOfSpeech", "moreSenses", "supplement", "aliases", "symbolName",
] as const satisfies readonly (keyof EntryInput)[];
/** 欄が増える前に残した記録 (元に戻す・確認カード) には無い欄。そのときは、どの項目でもこの値だった */
const BEFORE_EXTRA = { readingUnconfirmed: false, partOfSpeech: null, moreSenses: [], supplement: "", aliases: [], symbolName: null } satisfies Partial<EntryInput>;
/** 人が直せる欄だけ (回数は毎日数え直すので、変わっても「中身が変わった」とはみなさない) */
export function fieldsOf(e: DictionaryEntry): EntryInput {
  return { ...(Object.fromEntries(ENTRY_KEYS.map((k) => [k, e[k]])) as unknown as EntryInput), moreSenses: readSenses(e.moreSenses) };
}
export const sameFields = (a: EntryInput, b: EntryInput) => {
  const [x, y] = [{ ...BEFORE_EXTRA, ...a }, { ...BEFORE_EXTRA, ...b }];
  return ENTRY_KEYS.every((k) => JSON.stringify(x[k]) === JSON.stringify(y[k]));
};

/** 頼まれた欄だけを今の値に重ねる */
export function applyGiven(now: EntryInput, given: Given): EntryInput {
  const { senses, searchWords, kind, ...rest } = given;
  const next: EntryInput = { ...now, ...rest, kind: kind === NO_KIND ? null : (kind ?? now.kind), partOfSpeech: rest.partOfSpeech ?? now.partOfSpeech, symbolName: rest.symbolName ?? now.symbolName, aliases: searchWords ?? now.aliases };
  if (senses) {
    const list = [...now.moreSenses];
    for (const { no, text } of [...senses].sort((a, b) => a.no - b.no)) {
      const i = no - 2;
      if (i > list.length) throw new OpError(`語釈は今 ${now.moreSenses.length + 1} つです。足すなら、次の番号 ${list.length + 2} から順に入れてください`);
      list[i] = { id: list[i]?.id ?? randomUUID().slice(0, 8), text };
    }
    next.moreSenses = list;
  }
  try {
    return checkEntryInput("", next);
  } catch (e) {
    // カードを作る所からも呼ぶので、ここで AI に直させる失敗にする
    if (e instanceof DictionaryInputError) throw new OpError(e.message);
    throw e;
  }
}

/** トーク・ネットのページの写しを見る文 (サイトに出る、AI が書いた文の全部) */
export const written = (i: Extra) => [...(i.senses ?? []).map((s) => s.text), i.supplement, i.partOfSpeech, i.symbolName, ...(i.searchWords ?? [])].filter(Boolean).join("\n") || undefined;

/** ② から先もあれば番号を付ける */
export const senseLines = (e: Pick<EntryInput, "meaning" | "moreSenses">) => (e.moreSenses.length ? [e.meaning, ...e.moreSenses.map((s) => s.text)].map((t, n) => `${senseMark(n + 1)} ${t}`) : [e.meaning].filter(Boolean));

/** 辞典の入力の誤りは、AI に渡して直させてよい失敗 */
export async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof DictionaryInputError) throw new OpError(e.message);
    throw e;
  }
}

/** 「ブログ 3 回・トーク 1 回。はじめては 2026-05-11。まだサイトには出ません」 */
export function countLine(e: { stats: Prisma.JsonValue; firstAt: Date | null }): string {
  const { bySource: s } = readStats(e.stats);
  const blog = s.blog ?? 0;
  const talk = (s.talk ?? 0) + (s.talk_voice ?? 0);
  return blog + talk === 0 ? "ブログ・トークには 0 回" : `ブログ ${blog} 回・トーク ${talk} 回。はじめては ${toJstDateOnly(e.firstAt) ?? "不明"}`;
}

export async function findEntry(ctx: OpContext, id: string): Promise<DictionaryEntry> {
  assertSeen(ctx, "words", [id]);
  const e = await withSession(ctx.user, (tx) => tx.dictionaryEntry.findUnique({ where: { id } }));
  if (!e) throw new OpError("その辞典の項目は見つかりません");
  return e;
}

export const searchWords = defineOp({
  name: "dictionary.search",
  tool: "search_dictionary",
  label: "辞典を探す",
  risk: "read",
  roles: WRITERS,
  notWhileWriting: true,
  step: (i) => `辞典で「${i.q.slice(0, 20)}」を探しています`,
  description: "坂井新奈辞典の項目と、まだ採っていない候補を、言葉の一部で探す。項目を直す・サイトに出す・消す前に、これで id を確かめる。",
  input: z.object({ q: z.string().trim().min(1).max(60) }),
  async run({ user, seen }, { q }) {
    const like = { contains: q, mode: "insensitive" as const };
    const [entries, candidates] = await withSession(user, (tx) =>
      Promise.all([
        tx.dictionaryEntry.findMany({ where: { OR: [{ headword: like }, { reading: like }] }, orderBy: { headword: "asc" }, take: 20 }),
        tx.wordCandidate.findMany({ where: { term: like, entryId: null }, orderBy: { score: "desc" }, take: 10, select: { term: true, count: true } }),
      ]),
    );
    for (const e of entries) seen.words.set(e.id, { title: e.headword });
    return {
      entries: entries.map((e) => ({
        id: e.id, word: e.headword, reading: e.reading, kind: kindName(e.kind), meaning: e.meaning.slice(0, 300), ...extraOf(e, 300), onSite: e.published, used: countLine(e),
      })),
      candidates,
    };
  },
});

/** AI に見せる、書いてある欄だけ。`max` で切った文には「…（続きあり）」を付ける (切れた文をもとに書き直すと、後ろが消える) */
export function extraOf(e: DictionaryEntry | (EntryInput & { moreSenses: unknown }), max = Infinity) {
  const cut = (t: string) => (t.length > max ? `${t.slice(0, max)}…（続きあり。直す前に read_dictionary_word で全部を読む）` : t);
  const senses = readSenses(e.moreSenses);
  return {
    ...(senses.length ? { senses: senses.map((s, n) => ({ no: n + 2, text: cut(s.text) })) } : {}),
    ...(e.partOfSpeech ? { partOfSpeech: e.partOfSpeech } : {}),
    ...(e.supplement ? { supplement: cut(e.supplement) } : {}),
    ...(e.readingUnconfirmed ? { readingUnconfirmed: true } : {}),
    ...(e.symbolName ? { symbolName: e.symbolName } : {}),
    ...(e.aliases.length ? { searchWords: e.aliases } : {}),
  };
}

const Snapshot = z.object({ entryId: z.string(), exampleIds: z.array(z.string()), fields: z.custom<EntryInput>() });

export const addWordOp = defineOp({
  name: "dictionary.add",
  tool: "add_dictionary_word",
  label: "辞典に言葉を足す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add"],
  notWhileWriting: true,
  step: (i) => `「${i.word.slice(0, 20)}」を数えて、辞典に登録しています`,
  description:
    "坂井新奈辞典に言葉を登録する。頼んだ人が「辞典に入れて」「登録して」と言ったときだけ使う。ブログ・トークに 0 回の言葉も登録できるので、回数を理由に止めたり聞き返したりしない。" +
    `登録しただけではサイトに出ない。word は頼んだ人が言ったとおりの言葉。${MEANING_NOTE} kind は分かるときだけ: ${KIND_NOTE}`,
  input: z.object({ word: z.string().trim().min(1).max(MAX_TERM_LENGTH), reading: READING.optional(), kind: z.enum(KINDS).optional(), meaning: MEANING.optional() }),
  count: () => 1,
  async run(ctx, i) {
    await assertNoCopy(ctx, "意味", i.meaning);
    let detail: string | null = null;
    const id = await guarded(() =>
      addTerm(ctx.user, i.word, async (tx, created, candidate) => {
        const { word: _, ...given } = i;
        const entry = Object.keys(given).length ? await tx.dictionaryEntry.update({ where: { id: created.id }, data: applyGiven(fieldsOf(created), given) }) : created;
        const examples = await tx.dictionaryExample.findMany({ where: { entryId: entry.id }, select: { id: true } });
        detail = countLine(entry);
        await ctx.record(tx, {
          summary: `辞典に「${entry.headword}」を登録しました\n${detail}。まだサイトには出ません`,
          href: href(entry.id),
          count: 1,
          before: { candidate: candidate && { id: candidate.id, status: candidate.status, decidedById: candidate.decidedById, decidedAt: candidate.decidedAt } },
          after: { entryId: entry.id, exampleIds: examples.map((x) => x.id), fields: fieldsOf(entry) },
        });
      }),
    );
    const entry = await withSession(ctx.user, (tx) => tx.dictionaryEntry.findUniqueOrThrow({ where: { id } }));
    ctx.seen.words.set(id, { title: entry.headword });
    return detail
      ? { ok: true, added: true, id, word: entry.headword, used: detail, onSite: false }
      : { ok: true, added: false, note: "もう辞典にあります。何も変えていません", id, word: entry.headword, meaning: entry.meaning.slice(0, 300), onSite: entry.published };
  },
  async bulk(_ctx, i): Promise<CardDraft> {
    return {
      title: "辞典にもう 1 語足しますか？",
      button: "登録する",
      rows: [{ label: "言葉", lines: [i.word], strong: true }, ...(i.meaning ? [{ label: "意味", lines: [i.meaning] }] : [])],
      note: "登録しただけでは、サイトには出ません。",
      href: "/dictionary",
      state: {},
    };
  },
  async undo(tx, _user, saved) {
    const s = Snapshot.parse(saved.after);
    const { candidate } = saved.before as { candidate: { id: string; status: "pending" | "later" | "adopted" | "dismissed"; decidedById: string | null; decidedAt: string | null } | null };
    const now = await lockEntry(tx, s.entryId);
    const examples = await tx.dictionaryExample.findMany({ where: { entryId: s.entryId }, select: { id: true } });
    const mine = new Set(s.exampleIds);
    if (!sameFields(fieldsOf(now), s.fields) || examples.length !== mine.size || examples.some((x) => !mine.has(x.id))) {
      throw new OpError("登録したあとで項目が書き換えられているので戻せません。消すときは辞典の画面から消してください");
    }
    // 採った候補は、採る前の状態へ
    if (candidate) {
      await tx.wordCandidate.updateMany({
        where: { id: candidate.id, entryId: s.entryId },
        data: { status: candidate.status, entryId: null, decidedById: candidate.decidedById, decidedAt: candidate.decidedAt ? new Date(candidate.decidedAt) : null },
      });
    }
    await tx.dictionaryEntry.delete({ where: { id: s.entryId } });
  },
});

export async function lockEntry(tx: TransactionClient, id: string): Promise<DictionaryEntry> {
  await tx.$queryRaw`SELECT id FROM "DictionaryEntry" WHERE id = ${id} FOR UPDATE`;
  const e = await tx.dictionaryEntry.findUnique({ where: { id } });
  if (!e) throw new OpError("この項目はもう辞典にありません");
  return e;
}

const EDIT_INPUT = z
  .object({ id: ID, reading: READING.optional(), kind: z.enum([...KINDS, NO_KIND]).optional(), meaning: MEANING.optional() })
  .refine((i) => i.reading !== undefined || i.kind !== undefined || i.meaning !== undefined, "直す欄を 1 つ以上入れてください");
type EditInput = z.infer<typeof EDIT_INPUT>;

function edited(e: DictionaryEntry, { id: _, ...given }: EditInput): EntryInput {
  const next = applyGiven(fieldsOf(e), given);
  if (sameFields(next, fieldsOf(e))) throw new OpError(`「${e.headword}」は、もうその内容です`);
  return next;
}

/** 直す前と後。変わる欄だけ */
export function changeRows(before: EntryInput, after: EntryInput) {
  const show = (v: string | null) => v || "（空）";
  const showAll = (v: string[]) => (v.length ? v : ["（空）"]);
  const [was, now] = [senseLines(before), senseLines(after)];
  const line = (label: string, a: string, b: string) => (a !== b ? [{ label, lines: [`${show(a)} → ${show(b)}`] }] : []);
  return [
    ...line("読み", before.reading, after.reading),
    ...line("読みの印", before.readingUnconfirmed ? "未確認" : "確認済み", after.readingUnconfirmed ? "未確認" : "確認済み"),
    ...line("種類", kindName(before.kind), kindName(after.kind)),
    ...line("品詞", before.partOfSpeech ?? "", after.partOfSpeech ?? ""),
    ...(JSON.stringify(was) !== JSON.stringify(now) ? [{ label: "今の意味", lines: showAll(was) }, { label: "直した意味", lines: showAll(now) }] : []),
    ...line("補説", before.supplement, after.supplement),
    ...line("読み上げ用の名前", before.symbolName ?? "", after.symbolName ?? ""),
    ...line("検索だけに使う言葉", before.aliases.join("、"), after.aliases.join("、")),
    ...(before.moreSenses.some((s) => !after.moreSenses.some((x) => x.id === s.id)) || (before.supplement && !after.supplement)
      ? [{ label: "使用例", lines: ["消した語釈・補説に付いていた使用例は、①に移ります"] }]
      : []),
  ];
}

const SITE_NOTE = "サイトには、次にサイトが作り直されたときに出ます。すぐ出すなら辞典の画面の「サイトを再ビルド」を押してください (約 6 分。何語か直してから最後に 1 回でよい)。";
const SITE_LINK = [{ label: "「サイトを再ビルド」の画面へ", href: "/dictionary?tab=entries" }];

/** サイトに出ている項目を直す。AI の道具は `dictionary.edit` で、出ていると分かったときにここへ切り替わる */
export const editPublishedWordOp = defineOp({
  name: "dictionary.editPublished",
  tool: null,
  label: "サイトに出ている辞典の項目を直す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["edit"],
  step: "直す所を確かめています",
  description: "",
  input: EDIT_INPUT,
  async prepare(ctx, i): Promise<CardDraft> {
    const e = await findEntry(ctx, i.id);
    if (!e.published) throw new OpError(`「${e.headword}」は、いまはサイトに出ていません。もう一度頼めば、そのまま直せます`);
    await assertNoCopy(ctx, "意味", i.meaning);
    return {
      title: "サイトに出ている項目を直しますか？",
      button: "直す",
      rows: [{ label: "言葉", lines: [e.headword], strong: true }, ...changeRows(fieldsOf(e), edited(e, i))],
      note: "サイトの辞典に出る文が変わります。",
      href: href(e.id),
      state: { fields: fieldsOf(e) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    await guarded(() => saveEntry(ctx.user, i.id, (cur) => (assertUnchanged(cur, draft), edited(cur, i))));
    return { title: "辞典を直しました", rows: draft.rows.filter((r) => r.label !== "今の意味"), note: SITE_NOTE, links: SITE_LINK, href: href(i.id) };
  },
});

/** 確認カードで見た中身のままか (行を握ったあとで呼ばれる) */
function assertUnchanged(cur: DictionaryEntry, draft: CardDraft) {
  if (!sameFields(fieldsOf(cur), (draft.state as { fields: EntryInput }).fields)) throw new CardStale();
}

export const editWordOp = defineOp({
  name: "dictionary.edit",
  tool: "edit_dictionary_word",
  label: "辞典の項目を直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["edit", "add"],
  notWhileWriting: true,
  step: "辞典の項目を直しています",
  description:
    "辞典の項目の意味 (①の語釈)・読み・種類を直す。入れた欄だけが変わる。サイトに出ている項目なら、直さずに確認カードが出る。id は search_dictionary で確かめたもの。" +
    `${MEANING_NOTE} kind の ${NO_KIND} は種類なし。ほかは add_dictionary_word と同じ`,
  input: EDIT_INPUT,
  count: () => 1,
  async run(ctx, i) {
    const e = await findEntry(ctx, i.id);
    if (e.published) throw new NeedsConfirm(editPublishedWordOp);
    await assertNoCopy(ctx, "意味", i.meaning);
    await guarded(() =>
      saveEntry(
        ctx.user,
        i.id,
        (cur) => {
          // 読んだあとで人がサイトに出していたら、確認なしでは直さない
          if (cur.published) throw new NeedsConfirm(editPublishedWordOp);
          return edited(cur, i);
        },
        (tx, before, after) =>
          ctx.record(tx, {
            summary: `辞典の「${after.headword}」の${changedNames(before, after)}を直しました\nまだサイトには出ません`,
            href: href(after.id),
            count: 1,
            before: { fields: fieldsOf(before) },
            after: { entryId: after.id, exampleIds: [], fields: fieldsOf(after) },
          }),
      ),
    );
    return { ok: true, id: e.id, word: e.headword, onSite: false };
  },
  async bulk(ctx, i): Promise<CardDraft> {
    const e = await findEntry(ctx, i.id);
    if (e.published) throw new NeedsConfirm(editPublishedWordOp);
    return {
      title: "辞典の項目を直しますか？",
      button: "直す",
      rows: [{ label: "言葉", lines: [e.headword], strong: true }, ...changeRows(fieldsOf(e), edited(e, i))],
      note: "まだサイトには出ていない項目です。",
      href: href(e.id),
      state: { fields: fieldsOf(e) },
    };
  },
  async undo(tx, user, saved) {
    const s = Snapshot.parse(saved.after);
    const now = await lockEntry(tx, s.entryId);
    if (now.published) throw new OpError("直したあとでサイトに出しているので、ここからは戻せません。直すには、もう一度頼んでください");
    if (!sameFields(fieldsOf(now), s.fields)) throw new OpError("直したあとで項目が書き換えられているので戻せません。辞典の画面で直してください");
    const { fields } = saved.before as { fields: EntryInput };
    await tx.dictionaryEntry.update({ where: { id: s.entryId }, data: { ...fields, updatedById: user.id } });
  },
});

const changedNames = (a: DictionaryEntry, b: DictionaryEntry) =>
  changeRows(fieldsOf(a), fieldsOf(b)).filter((r) => r.label !== "今の意味").map((r) => r.label.replace("直した", "")).join("・");

/** サイトに出る欄のうち、書いてあるもの */
const siteRows = (e: EntryInput) => [
  ...(e.partOfSpeech ? [{ label: "品詞", lines: [e.partOfSpeech] }] : []),
  ...(e.supplement ? [{ label: "補説", lines: [e.supplement] }] : []),
  ...(e.readingUnconfirmed ? [{ label: "読み", lines: [`${e.reading || "（空）"}（未確認と出ます）`] }] : []),
  ...(e.symbolName ? [{ label: "読み上げ用の名前", lines: [e.symbolName] }] : []),
  ...(e.aliases.length ? [{ label: "検索だけに使う言葉", lines: [e.aliases.join("、")] }] : []),
];

export const publishWordOp = defineOp({
  name: "dictionary.publish",
  tool: "prepare_dictionary_publish",
  label: "辞典の項目をサイトに出す・下げる",
  risk: "confirm",
  roles: WRITERS,
  intents: ["publish", "hide"],
  notWhileWriting: true,
  step: "辞典の項目を確かめています",
  description: "辞典の項目をサイトに出す (publish: true)・サイトから下げる (publish: false) 確認カードを出す。変わるのは、頼んだ人がカードのボタンを押したとき。1 回に 1 語。",
  input: z.object({ id: ID, publish: z.boolean() }),
  async prepare(ctx, i): Promise<CardDraft> {
    const e = await findEntry(ctx, i.id);
    if (e.published === i.publish) throw new OpError(`「${e.headword}」は、もうサイトに${i.publish ? "出ています" : "出ていません"}`);
    return {
      title: i.publish ? "この言葉をサイトの辞典に出しますか？" : "この言葉をサイトの辞典から下げますか？",
      button: i.publish ? "サイトに出す" : "サイトから下げる",
      rows: [
        { label: "言葉", lines: [e.headword], strong: true },
        { label: "今", lines: [i.publish ? "サイトに出ていない → 出る" : "サイトに出ている → 出ない"] },
        ...(i.publish
          ? [
              e.meaning ? { label: "意味", lines: senseLines(fieldsOf(e)) } : { label: "意味", lines: ["まだ書かれていません。空のまま出ます"], warn: true },
              ...siteRows(fieldsOf(e)),
              { label: "回数", lines: [countLine(e)] },
            ]
          : [{ label: "残るもの", lines: ["意味・使用例は Akashic に残ります"] }]),
      ],
      note: "サイトに出る辞典が変わります。",
      href: href(e.id),
      state: { fields: fieldsOf(e) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    await guarded(() => saveEntry(ctx.user, i.id, (cur) => (assertUnchanged(cur, draft), { ...fieldsOf(cur), published: i.publish })));
    return {
      title: i.publish ? "サイトに出す印を付けました" : "サイトから下げる印を付けました",
      rows: draft.rows.filter((r) => r.label === "言葉"),
      note: i.publish ? SITE_NOTE : SITE_GONE,
      links: SITE_LINK,
      href: href(i.id),
    };
  },
});

export const deleteWordOp = defineOp({
  name: "dictionary.delete",
  tool: "prepare_dictionary_delete",
  label: "辞典の項目を消す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["remove"],
  notWhileWriting: true,
  step: "消す項目を確かめています",
  description: "辞典の項目を消す確認カードを出す。消えるのは、頼んだ人がカードのボタンを押したとき。1 回に 1 語。いま登録したばかりのものは「元に戻す」で消せる。",
  input: z.object({ id: ID }),
  async prepare(ctx, i): Promise<CardDraft> {
    const e = await findEntry(ctx, i.id);
    const examples = await withSession(ctx.user, (tx) => tx.dictionaryExample.count({ where: { entryId: e.id } }));
    return {
      title: "辞典からこの言葉を消しますか？",
      button: "消す",
      rows: [
        { label: "言葉", lines: [e.headword], strong: true },
        { label: "今", lines: [e.published ? "サイトに出ている → 消える" : "サイトには出ていない"], ...(e.published ? { warn: true } : {}) },
        { label: "消えるもの", lines: [`意味: ${senseLines(fieldsOf(e)).join(" ") || "（空）"}`, ...siteRows(fieldsOf(e)).map((r) => `${r.label}: ${r.lines.join(" ")}`), `選んだ使用例 ${examples} 件`] },
        { label: "候補", lines: ["「外した」になり、次の候補には出ません"] },
      ],
      note: "消すと「元に戻す」はできません。",
      href: href(e.id),
      state: { fields: fieldsOf(e) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const wasPublished = (draft.state as { fields: EntryInput }).fields.published;
    await guarded(() => deleteEntry(ctx.user, i.id, (cur) => assertUnchanged(cur, draft)));
    return {
      title: "辞典から消しました",
      rows: draft.rows.filter((r) => r.label === "言葉"),
      ...(wasPublished ? { note: SITE_GONE, links: SITE_LINK } : {}),
      href: "/dictionary",
    };
  },
});
