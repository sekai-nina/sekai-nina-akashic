import { intentsOf } from "@/lib/fitan/intents";
import * as z from "zod";
import type { Announcement } from "@prisma/client";
import { prisma, withSession, type TransactionClient } from "@/lib/db";
import { ANNOUNCEMENT_KINDS, AnnouncementInputError, normalizeAnnouncement } from "@/lib/domain/announcements";
import { ANNOUNCEMENT_KIND_LABELS, normalizeText, toJstDateOnly } from "@/lib/utils";
import { assertNoCopy } from "./copy";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, type CardDraft, type CardResult, type CardRow, type OpContext } from "./define";
import { saidUrl } from "./picked";
import { audit, WRITERS } from "./write";

/**
 * 公開サイトの「お知らせ」 (docs/fitan-pane-design.md の 15)。
 * 下書きを作る・直すのは、サイトに出ないので聞かずにする。公開・公開中のものを直す・消すのは確認カード。
 */
const hrefOf = (id: string) => `/announcements/${id}`;
/** 直した所をカードに出すとき、本文がこれより長ければ、変わった所の前後だけを出す */
const BODY_SHOWN = 1_500;
const LIST_SHOWN = 20;
/** お知らせだけは、サイトを作り直さなくても出る (stats Worker が読む) */
const GONE = "サイトからは数分で消えます。";

type Fields = Pick<Announcement, "title" | "body" | "kind" | "url">;
const fieldsOf = (a: Fields): Fields => ({ title: a.title, body: a.body, kind: a.kind, url: a.url });
const same = (a: Fields, b: Fields) => JSON.stringify(fieldsOf(a)) === JSON.stringify(fieldsOf(b));
const stateOf = (a: Pick<Announcement, "publishedAt">) => (!a.publishedAt ? "下書き" : a.publishedAt > new Date() ? `${toJstDateOnly(a.publishedAt)} に公開する予約` : "公開中");
const isLive = (a: Pick<Announcement, "publishedAt">) => !!a.publishedAt && a.publishedAt <= new Date();
/** 本文は 5,000 字までなので、全部出す */
const bodyLines = (s: string) => [s || "（なし）"];

/** 本文の変わった所。短ければ全文 */
function changedBody(before: string, after: string): [string[], string[]] {
  if (Math.max(before.length, after.length) <= BODY_SHOWN) return [bodyLines(before), bodyLines(after)];
  const short = Math.min(before.length, after.length);
  let head = 0;
  while (head < short && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < short - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const part = (s: string) => {
    const [from, to] = [Math.max(0, head - 40), Math.min(s.length, s.length - tail + 40)];
    return [`${from ? "…" : ""}${s.slice(from, to)}${to < s.length ? "…" : ""}`, `（全部で ${s.length} 字）`];
  };
  return [part(before), part(after)];
}

/** 全文を見せた印。書き換えられたら、見せ直す */
const readKey = (a: Pick<Announcement, "id" | "updatedAt">) => `announcement:${a.id}:${a.updatedAt.getTime()}`;

function checked(run: () => ReturnType<typeof normalizeAnnouncement>) {
  try {
    return run();
  } catch (e) {
    throw e instanceof AnnouncementInputError ? new OpError(e.message) : e;
  }
}

/** 開いている画面のお知らせ */
export async function announcementForAi(id: string, seen: OpContext["seen"]) {
  const a = await prisma.announcement.findUnique({ where: { id } });
  if (!a) return null;
  seen.announcements.set(a.id, { title: a.title });
  seen.opened.add(readKey(a));
  return { id: a.id, title: a.title, status: stateOf(a), kind: ANNOUNCEMENT_KIND_LABELS[a.kind], url: a.url, body: a.body };
}

export const listAnnouncementsOp = defineOp({
  name: "announcement.list",
  tool: "list_announcements",
  label: "お知らせを見る",
  risk: "read",
  roles: WRITERS,
  notWhileWriting: true,
  step: "お知らせを見ています",
  description: "公開サイトのお知らせ (下書きも) を新しい順に返す。直す・公開する・消す前に、これで id と今の文を確かめる。本文の全文は、1 件に絞ったとき (id を渡すとき) だけ返す。",
  input: z.object({ q: z.string().trim().max(60).default(""), id: ID.optional() }),
  async run({ user, seen }, i) {
    const all = await withSession(user, (tx) => tx.announcement.findMany({ orderBy: [{ publishedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }], take: 300 }));
    const words = normalizeText(i.q).split(" ").filter(Boolean);
    const hit = all.filter((a) => (!i.id || a.id === i.id) && words.every((w) => normalizeText(`${a.title} ${a.body}`).includes(w)));
    const shown = hit.slice(0, LIST_SHOWN);
    for (const a of shown) seen.announcements.set(a.id, { title: a.title });
    // 1 件だけなら、直せるように全文を返す
    const chars = shown.length === 1 ? 5_000 : 120;
    for (const a of shown) if (a.body.length <= chars) seen.opened.add(readKey(a));
    return { total: hit.length, items: shown.map((a) => ({ id: a.id, title: a.title, status: stateOf(a), date: toJstDateOnly(a.publishedAt ?? a.createdAt), kind: ANNOUNCEMENT_KIND_LABELS[a.kind], url: a.url, ...(a.body.length > chars ? { bodyStart: a.body.slice(0, chars), bodyIsCut: true } : { body: a.body }) })) };
  },
});

const SAVE_INPUT = z
  .object({
    id: ID.optional().describe("直すときだけ。list_announcements の id"),
    title: z.string().trim().min(1).max(120).optional(),
    body: z.string().trim().max(5_000).optional().describe("Markdown。直すときは、直したあとの全文"),
    kind: z.enum(ANNOUNCEMENT_KINDS as ["feature", "article", "info"]).optional().describe("feature=機能・article=記事・info=運営"),
    url: z.string().trim().max(2_000).optional().describe("サイト内は / で始まるパス。空なら消す"),
  })
  .refine((i) => i.id || i.title, "新しく作るときは title が要ります")
  .refine((i) => [i.title, i.body, i.kind, i.url].some((v) => v !== undefined), "変える欄を渡してください");
type SaveInput = z.output<typeof SAVE_INPUT>;

async function find(tx: TransactionClient, ctx: OpContext, id: string, lock = false) {
  assertSeen(ctx, "announcements", [id]);
  if (lock) await tx.$queryRaw`SELECT id FROM "Announcement" WHERE id = ${id} FOR UPDATE`;
  const a = await tx.announcement.findUnique({ where: { id } });
  if (!a) throw new OpError("そのお知らせは見つかりません");
  return a;
}

/** 全文を見せていない本文を、AI の全文で置き換えさせない (見せていない後ろが消える) */
function assertRead(ctx: OpContext, a: Announcement, i: { body?: string }) {
  if (i.body !== undefined && a.body && !ctx.confirmed && !ctx.seen.opened.has(readKey(a))) throw new OpError("このお知らせの本文は、全部は見せていません。list_announcements に id を渡して全文を読んでから直してください");
}

/** 文の中の URL */
const urlsIn = (s: string) => s.match(/https?:\/\/[^\s()[\]<>"'、。」』]+/gi) ?? [];

function merged(now: Announcement | null, i: SaveInput): Fields {
  const base: Fields = now ? fieldsOf(now) : { title: "", body: "", kind: "info", url: null };
  const { publishedAt: _, ...next } = checked(() =>
    normalizeAnnouncement({ title: i.title ?? base.title, body: i.body ?? base.body, kind: i.kind ?? base.kind, url: i.url ?? base.url }),
  );
  return next;
}

function changeRows(before: Fields, after: Fields): CardRow[] {
  const [old, next] = changedBody(before.body, after.body);
  return [
    ...(before.title !== after.title ? [{ label: "見出し", lines: [`今: ${before.title}`, `あと: ${after.title}`], strong: true }] : []),
    ...(before.body !== after.body ? [{ label: "今の本文", lines: old }, { label: "直した本文", lines: next }] : []),
    ...(before.kind !== after.kind ? [{ label: "種類", lines: [`${ANNOUNCEMENT_KIND_LABELS[before.kind]} → ${ANNOUNCEMENT_KIND_LABELS[after.kind]}`] }] : []),
    ...(before.url !== after.url ? [{ label: "リンク", lines: [`${before.url ?? "（なし）"} → ${after.url ?? "（なし）"}`] }] : []),
  ];
}

const Saved = z.object({ id: z.string(), created: z.boolean(), fields: z.custom<Fields>(), publishedAt: z.string().nullable() });

export const saveAnnouncementOp = defineOp({
  name: "announcement.save",
  tool: "save_announcement",
  label: "お知らせの下書きを作る・直す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add", "create", "edit"],
  about: "announcement",
  notWhileWriting: true,
  step: "お知らせを書いています",
  description:
    "公開サイトのお知らせの下書きを作る (id なし)・直す (id あり。渡した欄だけが変わる)。下書きはサイトに出ない。公開中のものを直すときは確認カードになる。" +
    "文は頼んだ人が言ったことだけで短く書き、言っていない事実を足さない。公開は prepare_announcement_publish。",
  input: SAVE_INPUT,
  async resolve(ctx, i) {
    if (i.url && /^https?:/i.test(i.url) && !saidUrl(ctx.said, i.url)) throw new OpError("その URL は、頼んだ人の文にありません");
    const now = i.id && i.body ? await prisma.announcement.findUnique({ where: { id: i.id }, select: { body: true } }) : null;
    const strange = urlsIn(i.body ?? "").find((u) => !saidUrl(ctx.said, u) && !now?.body.includes(u));
    if (strange) throw new OpError(`本文の ${strange} は、今の本文にも頼んだ人の文にもありません`);
    await assertNoCopy(ctx, "お知らせ", [i.title, i.body].filter(Boolean).join("\n") || undefined);
    return i;
  },
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const now = i.id ? await withSession(ctx.user, (tx) => find(tx, ctx, i.id!)) : null;
    if (now) assertRead(ctx, now, i);
    const next = merged(now, i);
    if (now && same(now, next)) throw new OpError("もう、そのとおりになっています");
    const live = !!now && isLive(now);
    const reserved = !!now?.publishedAt && !live;
    return {
      title: live ? "サイトに出ているお知らせを直しますか？" : reserved ? "公開を予約したお知らせを直しますか？" : now ? "お知らせの下書きを直しますか？" : "お知らせの下書きを作りますか？",
      button: now ? "直す" : "作る",
      rows: now
        ? [...(now.title === next.title ? [{ label: "見出し", lines: [now.title], strong: true }] : []), { label: "今", lines: [stateOf(now)] }, ...changeRows(now, next)]
        : [{ label: "見出し", lines: [next.title], strong: true }, { label: "本文", lines: bodyLines(next.body) }, { label: "種類", lines: [ANNOUNCEMENT_KIND_LABELS[next.kind]] }, ...(next.url ? [{ label: "リンク", lines: [next.url] }] : [])],
      note: live ? "サイトのお知らせの文が、数分で変わります。押したあとも「元に戻す」で戻せます。" : reserved ? "予約した日時に、直した文がサイトに出ます。" : "下書きは、サイトには出ません。",
      href: now ? hrefOf(now.id) : "/announcements",
      state: { now: now && { ...fieldsOf(now), publishedAt: now.publishedAt?.toISOString() ?? null } },
      exposes: live || reserved,
    };
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      const now = i.id ? await find(tx, ctx, i.id, true) : null;
      if (now) assertRead(ctx, now, i);
      if (now?.publishedAt && !ctx.confirmed) throw new NeedsConfirm();
      const next = merged(now, i);
      if (now && same(now, next)) return { ok: true, changed: false, note: "もう、そのとおりになっています" };
      const row = now ? await tx.announcement.update({ where: { id: now.id }, data: next }) : await tx.announcement.create({ data: next });
      await ctx.record(tx, {
        summary: now ? `お知らせ「${row.title}」を直しました\n${stateOf(row)}` : `お知らせの下書き「${row.title}」を作りました\nまだサイトには出ません`,
        href: hrefOf(row.id),
        count: 1,
        before: { fields: now && fieldsOf(now) },
        after: { id: row.id, created: !now, fields: fieldsOf(row), publishedAt: row.publishedAt?.toISOString() ?? null } satisfies z.infer<typeof Saved>,
      });
      await audit(tx, ctx, now ? "announcement.update" : "announcement.create", "Announcement", row.id, { title: row.title, published: !!row.publishedAt });
      ctx.seen.announcements.set(row.id, { title: row.title });
      ctx.seen.opened.add(readKey(row));
      return { ok: true, id: row.id, title: row.title, status: stateOf(row) };
    });
  },
  async undo(tx, _user, saved) {
    const s = Saved.parse(saved.after);
    await tx.$queryRaw`SELECT id FROM "Announcement" WHERE id = ${s.id} FOR UPDATE`;
    const now = await tx.announcement.findUnique({ where: { id: s.id } });
    if (!now) throw new OpError("このお知らせはもうありません");
    if (!same(now, s.fields)) throw new OpError("そのあとで書き換えられているので戻せません");
    if (s.created) {
      if (now.publishedAt) throw new OpError("もう公開しているので、ここからは戻せません。消すには、もう一度頼んでください");
      await tx.announcement.delete({ where: { id: s.id } });
    } else {
      // 下書きのときの直しを公開後に戻すと、確認なしでサイトの文が変わる
      if ((now.publishedAt?.toISOString() ?? null) !== s.publishedAt) throw new OpError("そのあとで公開したか下げているので、ここからは戻せません。直すには、もう一度頼んでください");
      await tx.announcement.update({ where: { id: s.id }, data: (saved.before as { fields: Fields }).fields });
    }
  },
});

/** 「2027-01-05T12:00」(日本時間)。暦に無ければ null */
function atOf(s: string): Date | null {
  const d = new Date(`${s}:00+09:00`);
  return !Number.isNaN(d.getTime()) && jstTime(d) === s.replace("T", " ") ? d : null;
}
const jstTime = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");

const snapshot = (a: Announcement) => ({ ...fieldsOf(a), publishedAt: a.publishedAt?.toISOString() ?? null });
/** カードを出したときの中身のままか */
const unchanged = (a: Announcement, draft: CardDraft) => JSON.stringify(snapshot(a)) === JSON.stringify((draft.state as { now: object }).now);

export const publishAnnouncementOp = defineOp({
  name: "announcement.publish",
  tool: "prepare_announcement_publish",
  label: "お知らせを公開する・下書きに戻す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["publish", "hide", "edit"],
  about: "announcement",
  notWhileWriting: true,
  step: "お知らせを確かめています",
  description: "お知らせを公開サイトに出す (publish: true)・下書きに戻してサイトから下げる (publish: false) 確認カードを出す。at を渡すと、その日時 (日本時間) に公開する予約や、公開日時の変更になる。言われたときだけ渡す。1 回に 1 件。",
  input: z
    .object({ id: ID, publish: z.boolean(), at: z.string().regex(/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional().describe("公開する日時 (日本時間)。例 2027-01-05T12:00。時刻が言われていなければ聞く") })
    .refine((i) => i.publish || !i.at, "下書きに戻すときは at を渡せません")
    .refine((i) => !i.at || atOf(i.at) !== null, "暦にない日時です"),
  async resolve(ctx, i) {
    const asked = intentsOf(ctx.said);
    // 「文を直して」だけの頼みで、公開のカードを出さない (日時の変更は「直して」でもよい)
    if (!i.at && !asked.has("publish") && !asked.has("hide")) throw new OpError("公開する・下書きに戻すことは頼まれていません");
    return i;
  },
  async prepare(ctx, i): Promise<CardDraft> {
    const a = await withSession(ctx.user, (tx) => find(tx, ctx, i.id));
    const at = i.at ? atOf(i.at)! : null;
    if (at && a.publishedAt?.getTime() === at.getTime()) throw new OpError("もう、その日時になっています");
    if (!at && (i.publish ? isLive(a) : !a.publishedAt)) throw new OpError(`もう${i.publish ? "公開しています" : "下書きです"}`);
    const later = !!at && at > new Date();
    return {
      title: at && a.publishedAt ? "お知らせの公開日時を変えますか？" : later ? "このお知らせの公開を予約しますか？" : i.publish ? "このお知らせを公開しますか？" : isLive(a) ? "このお知らせをサイトから下げますか？" : "公開の予約を取り消しますか？",
      button: at && a.publishedAt ? "変える" : later ? "予約する" : i.publish ? "公開する" : "下書きに戻す",
      rows: [
        { label: "見出し", lines: [a.title], strong: true },
        { label: "今", lines: [stateOf(a), ...(a.publishedAt ? [`公開日時: ${jstTime(a.publishedAt)}`] : [])] },
        ...(at ? [{ label: "公開日時", lines: [`${jstTime(at)}（日本時間）`], strong: true }] : []),
        ...(at && isLive(a) && later ? [{ label: "気をつけること", lines: ["その日時まで、サイトから消えます"], warn: true }] : []),
        ...(i.publish ? [{ label: "本文", lines: bodyLines(a.body), warn: !a.body }, { label: "種類", lines: [ANNOUNCEMENT_KIND_LABELS[a.kind]] }, ...(a.url ? [{ label: "リンク", lines: [a.url] }] : [])] : []),
      ],
      note: later ? "その日時を過ぎると、数分で公開サイトのトップと「お知らせ」に出ます。取り消すときは「下書きに戻して」と頼んでください。" : i.publish ? "押すと数分で、公開サイトのトップと「お知らせ」に出ます。" : "サイトには出なくなり、文は Akashic に下書きで残ります。公開し直すと、公開日はその日になります。",
      href: hrefOf(a.id),
      state: { now: snapshot(a) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    await withSession(ctx.user, async (tx) => {
      const a = await find(tx, ctx, i.id, true);
      if (!unchanged(a, draft)) throw new CardStale();
      await tx.announcement.update({ where: { id: a.id }, data: { publishedAt: i.at ? atOf(i.at) : i.publish ? new Date() : null } });
      await tx.auditLog.create({ data: { actorId: ctx.user.id, action: "announcement.update", targetType: "Announcement", targetId: a.id, metadata: { title: a.title, published: i.publish, via: "fitan" } } });
    });
    const later = !!i.at && atOf(i.at)! > new Date();
    return { title: later ? "お知らせの公開を予約しました" : i.publish ? "お知らせを公開にしました" : "お知らせを下書きに戻しました", rows: draft.rows.slice(0, 1), note: later ? `${jstTime(atOf(i.at!)!)} を過ぎると、数分でサイトに出ます。` : i.publish ? "サイトには数分で出ます。" : GONE, href: draft.href };
  },
});

export const deleteAnnouncementOp = defineOp({
  name: "announcement.delete",
  tool: "prepare_announcement_delete",
  label: "お知らせを消す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["remove"],
  about: "announcement",
  notWhileWriting: true,
  step: "お知らせを確かめています",
  description: "お知らせを消す確認カードを出す。サイトから下げるだけなら prepare_announcement_publish を publish: false で使う。1 回に 1 件。",
  input: z.object({ id: ID }),
  async prepare(ctx, i): Promise<CardDraft> {
    const a = await withSession(ctx.user, (tx) => find(tx, ctx, i.id));
    return {
      title: "このお知らせを消しますか？",
      button: "消す",
      rows: [{ label: "見出し", lines: [a.title], strong: true }, { label: "今", lines: [stateOf(a)], warn: isLive(a) }, { label: "消える本文", lines: bodyLines(a.body) }],
      note: `「元に戻す」はありません。${isLive(a) ? "公開サイトからも、数分で消えます。" : ""}`,
      href: hrefOf(a.id),
      state: { now: snapshot(a) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    let live = false;
    await withSession(ctx.user, async (tx) => {
      const a = await find(tx, ctx, i.id, true);
      if (!unchanged(a, draft)) throw new CardStale();
      live = isLive(a);
      await tx.announcement.delete({ where: { id: a.id } });
      await tx.auditLog.create({ data: { actorId: ctx.user.id, action: "announcement.delete", targetType: "Announcement", targetId: a.id, metadata: { title: a.title, via: "fitan" } } });
    });
    return { title: "お知らせを消しました", rows: draft.rows.slice(0, 1), ...(live ? { note: GONE } : {}), href: "/announcements" };
  },
});
