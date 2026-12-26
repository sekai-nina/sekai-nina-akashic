import * as z from "zod";
import type { DictionaryEntry, DictionaryKind, Prisma } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { addTerm, deleteEntry, DictionaryInputError, MAX_TERM_LENGTH, readStats, saveEntry, type EntryInput } from "@/lib/domain/dictionary";
import { findTalkCopies } from "@/lib/domain/talk-copy";
import { copiedFromPage } from "@/lib/fitan/proposal";
import { DICTIONARY_KIND_LABELS, toJstDateOnly } from "@/lib/utils";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, type CardDraft, type CardResult, type OpContext } from "./define";

/**
 * 坂井新奈辞典 (docs/nina-dictionary-design.md)。
 *
 * サイトに出ていない項目を足す・直すのは、すぐ戻せるので聞かずにする。**サイトに出ている項目を直す・出す・下げる・消すは
 * 確認カード。** 本人の文に 0 回の言葉も足せる (回数は見せるだけで、登録を止めない)。
 */
const WRITERS = ["admin", "member"] as const;
const KINDS = Object.keys(DICTIONARY_KIND_LABELS) as [DictionaryKind, ...DictionaryKind[]];
const KIND_NOTE = KINDS.map((k) => `${k}=${DICTIONARY_KIND_LABELS[k]}`).join("・");
const href = (id: string) => `/dictionary/${id}`;

const MEANING = z.string().trim().max(2_000);
const READING = z.string().trim().max(200);
const MEANING_NOTE = "meaning は頼んだ人が言ったことをもとに短く書く。頼まれていない説明は足さない。トーク (有料のメッセージ) の文を写さない。reading はひらがな。";

const ENTRY_KEYS = ["headword", "reading", "kind", "meaning", "patterns", "published", "relatedIds", "articleIds"] as const satisfies readonly (keyof EntryInput)[];
/** 人が直せる欄だけ (回数は毎日数え直すので、変わっても「中身が変わった」とはみなさない) */
function fieldsOf(e: DictionaryEntry): EntryInput {
  return Object.fromEntries(ENTRY_KEYS.map((k) => [k, e[k]])) as unknown as EntryInput;
}
const sameFields = (a: EntryInput, b: EntryInput) => ENTRY_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

/** 辞典の入力の誤りは、AI に渡して直させてよい失敗 */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof DictionaryInputError) throw new OpError(e.message);
    throw e;
  }
}

/** AI が書いた意味に、この会話で読んだトークの文・ネットのページの文が写っていれば断る。頼んだ人が自分で書いた文は数えない */
async function assertNoCopy(ctx: OpContext, meaning: string | undefined) {
  if (!meaning || ctx.confirmed) return;
  const copies = await findTalkCopies(ctx.user, meaning, { assetIds: [...ctx.seen.assets.keys()].slice(-100), baseline: ctx.request });
  if (copies.length) throw new OpError("意味の文に、トークの文とほぼ同じ所があります。トークの文は写せないので、自分の言葉で書き直してください");
  if (copiedFromPage(meaning, [...ctx.seen.web.values()].flatMap((p) => p.quotes), ctx.request)) {
    throw new OpError("意味の文に、ネットのページの文とほぼ同じ所があります。自分の言葉で短く書き直してください");
  }
}

/** 「ブログ 3 回・トーク 1 回。はじめては 2026-05-11。まだサイトには出ません」 */
function countLine(e: { stats: Prisma.JsonValue; firstAt: Date | null }): string {
  const { bySource: s } = readStats(e.stats);
  const blog = s.blog ?? 0;
  const talk = (s.talk ?? 0) + (s.talk_voice ?? 0);
  return blog + talk === 0 ? "ブログ・トークには 0 回" : `ブログ ${blog} 回・トーク ${talk} 回。はじめては ${toJstDateOnly(e.firstAt) ?? "不明"}`;
}

async function findEntry(ctx: OpContext, id: string): Promise<DictionaryEntry> {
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
        id: e.id, word: e.headword, reading: e.reading, kind: DICTIONARY_KIND_LABELS[e.kind], meaning: e.meaning.slice(0, 300), onSite: e.published, used: countLine(e),
      })),
      candidates,
    };
  },
});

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
    await assertNoCopy(ctx, i.meaning);
    let detail: string | null = null;
    const id = await guarded(() =>
      addTerm(ctx.user, i.word, async (tx, created, candidate) => {
        const { word: _, ...given } = i;
        if (given.reading && !/^[\p{sc=Hiragana}ー・\s]+$/u.test(given.reading)) throw new DictionaryInputError("読みはひらがなで書いてください");
        const entry = Object.keys(given).length ? await tx.dictionaryEntry.update({ where: { id: created.id }, data: given }) : created;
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

async function lockEntry(tx: TransactionClient, id: string): Promise<DictionaryEntry> {
  await tx.$queryRaw`SELECT id FROM "DictionaryEntry" WHERE id = ${id} FOR UPDATE`;
  const e = await tx.dictionaryEntry.findUnique({ where: { id } });
  if (!e) throw new OpError("この項目はもう辞典にありません");
  return e;
}

const EDIT_INPUT = z
  .object({ id: ID, reading: READING.optional(), kind: z.enum(KINDS).optional(), meaning: MEANING.optional() })
  .refine((i) => i.reading !== undefined || i.kind !== undefined || i.meaning !== undefined, "直す欄を 1 つ以上入れてください");
type EditInput = z.infer<typeof EDIT_INPUT>;

function edited(e: DictionaryEntry, { id: _, ...given }: EditInput): EntryInput {
  const next = { ...fieldsOf(e), ...given };
  if (sameFields(next, fieldsOf(e))) throw new OpError(`「${e.headword}」は、もうその内容です`);
  return next;
}

/** 直す前と後。変わる欄だけ */
function changeRows(before: EntryInput, after: EntryInput) {
  const show = (v: string) => v || "（空）";
  return [
    ...(before.reading !== after.reading ? [{ label: "読み", lines: [`${show(before.reading)} → ${show(after.reading)}`] }] : []),
    ...(before.kind !== after.kind ? [{ label: "種類", lines: [`${DICTIONARY_KIND_LABELS[before.kind]} → ${DICTIONARY_KIND_LABELS[after.kind]}`] }] : []),
    ...(before.meaning !== after.meaning ? [{ label: "今の意味", lines: [show(before.meaning)] }, { label: "直した意味", lines: [show(after.meaning)] }] : []),
  ];
}

const SITE_NOTE = "サイトには、次にサイトが作り直されたときに出ます。すぐ出すなら「今日の発見」の画面の「サイトを更新」を押してください。";
const SITE_LINK = [{ label: "「サイトを更新」の画面へ", href: "/discoveries" }];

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
    await assertNoCopy(ctx, i.meaning);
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
    "辞典の項目の意味・読み・種類を直す。入れた欄だけが変わる。サイトに出ている項目なら、直さずに確認カードが出る。id は search_dictionary で確かめたもの。" + MEANING_NOTE,
  input: EDIT_INPUT,
  count: () => 1,
  async run(ctx, i) {
    const e = await findEntry(ctx, i.id);
    if (e.published) throw new NeedsConfirm(editPublishedWordOp);
    await assertNoCopy(ctx, i.meaning);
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
  [a.meaning !== b.meaning && "意味", a.reading !== b.reading && "読み", a.kind !== b.kind && "種類"].filter(Boolean).join("・");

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
              e.meaning ? { label: "意味", lines: [e.meaning] } : { label: "意味", lines: ["まだ書かれていません。空のまま出ます"], warn: true },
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
      note: i.publish ? SITE_NOTE : SITE_NOTE.replace("出ます。すぐ出すなら", "消えます。すぐ消すなら"),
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
        { label: "消えるもの", lines: [`意味: ${e.meaning || "（空）"}`, `選んだ使用例 ${examples} 件`] },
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
      ...(wasPublished ? { note: SITE_NOTE.replace("出ます。すぐ出すなら", "消えます。すぐ消すなら"), links: SITE_LINK } : {}),
      href: "/dictionary",
    };
  },
});
