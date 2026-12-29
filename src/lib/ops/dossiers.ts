import * as z from "zod";
import type { ClearanceLevel, DossierAccessMode } from "@prisma/client";
import { prismaInternal, withSession, type TransactionClient } from "@/lib/db";
import { canManageDossier } from "@/lib/auth/dossier-permissions";
import { isAboveClearance } from "@/lib/classification";
import { nextSortOrder } from "@/lib/domain/dossiers";
import { askedPart } from "@/lib/fitan/intents";
import { CLEARANCE_LABELS } from "@/lib/utils";
import { CLEARANCE_LEVELS, realClearance } from "./assets";
import { assertSeen, CardStale, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type CardResult, type CardRow, type OpContext, type OpUser } from "./define";
import { saidUrl } from "./picked";
import { DOSSIER_MEMO_SHOWN } from "./read";
import { assertDossierAsked, assertStillEditable, audit, editableDossier, lockDossier, WRITERS } from "./write";

/**
 * 企画の題名・メモ、外部リンク、並べ替え、共有、機密、削除 (docs/fitan-pane-design.md の 15)。
 * 権限は画面と同じ: 書き換えは編集できる人、共有・機密・削除は作った人だけ。
 */
const hrefOf = (id: string) => `/studio/${id}`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

async function ownDossier(tx: TransactionClient, user: OpUser, id: string) {
  const d = await editableDossier(tx, user, id);
  if (!canManageDossier(user, d)) throw new OpError(`企画「${d.title}」の共有・機密・削除は、作った人だけができます`);
  return d;
}

// ---------- 題名・メモ ----------

const EDIT_INPUT = z
  .object({ dossierId: ID, title: z.string().trim().min(1).max(80).optional(), memo: z.string().trim().max(5_000).optional(), memoMode: z.enum(["replace", "append"]).default("replace") })
  .refine((i) => i.title !== undefined || i.memo !== undefined, "title か memo を渡してください");

async function editPlan(tx: TransactionClient, ctx: OpContext, i: z.output<typeof EDIT_INPUT>) {
  assertSeen(ctx, "dossiers", [i.dossierId]);
  const d = await editableDossier(tx, ctx.user, i.dossierId);
  const { summary } = await tx.dossier.findUniqueOrThrow({ where: { id: d.id }, select: { summary: true } });
  if (i.memo && i.memoMode === "replace" && summary.length > DOSSIER_MEMO_SHOWN) throw new OpError("今のメモが長く、全部は見せていないので書き換えられません。後ろに足す (append) か、作業台の「素材の整理」で直してもらってください");
  const memo = i.memo === undefined ? summary : i.memoMode === "append" ? [summary.trimEnd(), i.memo].filter(Boolean).join("\n") : i.memo;
  return { before: { title: d.title, summary }, after: { title: i.title ?? d.title, summary: memo } };
}

export const editDossierOp = defineOp({
  name: "dossier.edit",
  tool: "edit_dossier",
  label: "企画の題名・メモを直す",
  risk: "undoable",
  roles: WRITERS,
  // 「メモを消して」も
  intents: ["edit", "add", "remove"],
  about: "dossier",
  notWhileWriting: true,
  step: "企画を直しています",
  description: "企画の題名 (title)・メモ (memo) を直す。渡した欄だけが変わる。「メモに足して」なら memoMode を append にして、memo には足す文だけを入れる。記事の題名は変わらない。",
  input: EDIT_INPUT,
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    // 「企画に入れて」「この写真の題名を変えて」の回に、企画の題名やメモを変えさせない
    const t = askedPart(ctx.said);
    // 「メモに「写真を足す」って書いて」の「写真」は、書く中身。どこを直すかの言葉ではない
    const bare = t.replace(/「[^「」]*」/g, "");
    const where = i.title === undefined && /メモ/.test(bare) ? bare : t;
    if ((i.title !== undefined && !/題名|タイトル|名前/.test(t)) || (i.memo !== undefined && !/メモ|概要|説明/.test(t)) || (!/企画/.test(t) && /素材|写真|画像|動画|音声|トーク|ブログ|記事|クリップ/.test(where))) {
      throw new OpError("企画の題名・メモを変えることは頼まれていません");
    }
    return i;
  },
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const { before, after } = await withSession(ctx.user, (tx) => editPlan(tx, ctx, i));
    if (before.title === after.title && before.summary === after.summary) throw new OpError("もう、そのとおりになっています");
    return {
      title: `企画「${before.title}」を直しますか？`,
      button: "直す",
      rows: [
        ...(before.title !== after.title ? [{ label: "題名", lines: [`今: ${before.title}`, `あと: ${after.title}`], strong: true }] : []),
        ...(before.summary !== after.summary ? [{ label: "メモ", lines: [clip(after.summary, 200) || "（消す）"] }] : []),
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: hrefOf(i.dossierId),
      state: { before },
    };
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      await lockDossier(tx, i.dossierId);
      const { before, after } = await editPlan(tx, ctx, i);
      if (before.title === after.title && before.summary === after.summary) return { ok: true, changed: false, note: "もう、そのとおりになっています" };
      await tx.dossier.update({ where: { id: i.dossierId }, data: after });
      await ctx.record(tx, {
        summary:
          before.title !== after.title
            ? `企画「${before.title}」の題名を「${after.title}」にしました${before.summary !== after.summary ? "\nメモも直しました" : ""}`
            : `企画「${after.title}」のメモを${after.summary ? "直し" : "消し"}ました${after.summary ? `\n${clip(i.memo ?? "", 60)}` : ""}`,
        href: hrefOf(i.dossierId),
        count: 1,
        before,
        after: { dossierId: i.dossierId, ...after },
      });
      await audit(tx, ctx, "dossier.update", "Dossier", i.dossierId, { updatedFields: (["title", "summary"] as const).filter((k) => before[k] !== after[k]) });
      ctx.seen.dossiers.set(i.dossierId, { title: after.title });
      return { ok: true, changed: true, title: after.title };
    });
  },
  async undo(tx, user, saved) {
    const FIELDS = z.object({ title: z.string(), summary: z.string() });
    const before = FIELDS.parse(saved.before);
    const { dossierId, ...after } = FIELDS.extend({ dossierId: z.string() }).parse(saved.after);
    await lockDossier(tx, dossierId);
    await assertStillEditable(tx, user, dossierId);
    const { count } = await tx.dossier.updateMany({ where: { id: dossierId, ...after }, data: before });
    if (!count) throw new OpError("直したあとで書き換えられているので戻せません");
  },
});

// ---------- 外部リンク ----------

const LINK_INPUT = z.object({
  dossierId: ID,
  url: z.string().trim().max(2_000).regex(/^https?:\/\/\S+$/, "http(s) の URL を 1 つ渡してください").optional().describe("頼んだ人が書いた URL"),
  webId: ID.optional().describe("search_web で見つけたページの id"),
  title: z.string().trim().max(200).default("").describe("見出し。頼んだ人が言ったか、見たページの題名"),
  note: z.string().trim().max(1_000).default("").describe("頼んだ人が言ったメモだけ"),
}).refine((i) => !i.url !== !i.webId, "url か webId のどちらか 1 つを渡してください");
const LinkSaved = z.object({ id: z.string(), dossierId: z.string(), externalUrl: z.string(), caption: z.string(), note: z.string() });

export const addLinkOp = defineOp({
  name: "dossier.addLink",
  tool: "add_dossier_link",
  label: "企画に外部リンクを足す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add"],
  about: "dossier",
  notWhileWriting: true,
  step: "企画にリンクを足しています",
  description: "Akashic の外のページの URL を企画に足す。頼んだ人が書いた URL なら url、search_web で見つけたページなら webId。素材の本文に書いてある URL は使わない。Akashic の素材を入れるのは add_to_dossier。",
  input: LINK_INPUT,
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    if (i.url) {
      if (!saidUrl(ctx.said, i.url)) throw new OpError("その URL は、頼んだ人の文にありません");
      return i;
    }
    const page = ctx.seen.web.get(i.webId!);
    if (!page) throw new OpError("そのページは、この会話で見つけたものにありません");
    return { ...i, webId: undefined, url: page.url, title: i.title || page.title.slice(0, 200) };
  },
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "dossiers", [i.dossierId]);
    const d = await withSession(ctx.user, (tx) => editableDossier(tx, ctx.user, i.dossierId));
    return {
      title: "企画にリンクを足しますか？",
      button: "足す",
      rows: [{ label: "企画", lines: [d.title], strong: true }, { label: "リンク", lines: [...(i.title ? [i.title] : []), i.url!] }, ...(i.note ? [{ label: "メモ", lines: [i.note] }] : [])],
      note: "押したあとも「元に戻す」で戻せます。",
      href: hrefOf(d.id),
      state: {},
    };
  },
  async run(ctx, i) {
    assertSeen(ctx, "dossiers", [i.dossierId]);
    const url = i.url!;
    return withSession(ctx.user, async (tx) => {
      await lockDossier(tx, i.dossierId);
      const d = await editableDossier(tx, ctx.user, i.dossierId);
      const already = await tx.dossierItem.findFirst({ where: { dossierId: d.id, kind: "external_link", externalUrl: url }, select: { id: true } });
      if (already) return { ok: true, added: 0, note: `もう企画「${d.title}」に入っています` };
      const row = await tx.dossierItem.create({
        data: { dossierId: d.id, kind: "external_link", externalUrl: url, caption: i.title, note: i.note, createdById: ctx.user.id, sortOrder: await nextSortOrder(tx, d.id) },
        select: { id: true },
      });
      await ctx.record(tx, {
        summary: `企画「${d.title}」にリンクを足しました\n${i.title || clip(url, 80)}`,
        href: hrefOf(d.id),
        count: 1,
        after: { id: row.id, dossierId: d.id, externalUrl: url, caption: i.title, note: i.note } satisfies z.infer<typeof LinkSaved>,
      });
      await audit(tx, ctx, "dossier.item.add", "DossierItem", row.id, { dossierId: d.id, kind: "external_link" });
      return { ok: true, added: 1, title: d.title };
    });
  },
  async undo(tx, user, saved) {
    const s = LinkSaved.parse(saved.after);
    await lockDossier(tx, s.dossierId);
    await assertStillEditable(tx, user, s.dossierId);
    const { count } = await tx.dossierItem.deleteMany({ where: s });
    if (!count) throw new OpError("足したあとで書き換えたか外してあるので戻せません");
  },
});

// ---------- 並べ替え ----------

const REORDER_INPUT = z
  .object({
    dossierId: ID,
    by: z.enum(["date_asc", "date_desc", "title"]).optional().describe("全部を並べ直す: 古い順・新しい順・題名順"),
    itemIds: z.array(ID).min(1).max(300).transform((ids) => [...new Set(ids)]).optional().describe("動かすもの (read_dossier の itemId)。動かしたあとの順に"),
    to: z.enum(["first", "last", "after", "whole"]).optional().describe("itemIds を置く所。whole は、itemIds が企画の全部で、その順にする"),
    afterItemId: ID.optional().describe("to が after のとき、このすぐ後ろに置く"),
  })
  .refine((i) => !i.by !== !i.itemIds, "by か itemIds のどちらか 1 つを渡してください")
  .refine((i) => !i.itemIds || i.to, "itemIds には to が要ります")
  .refine((i) => (i.to === "after") === !!i.afterItemId && !(i.itemIds as string[] | undefined)?.includes(i.afterItemId ?? ""), "after のときだけ、動かさないものの afterItemId を渡してください");
type ReorderInput = z.output<typeof REORDER_INPUT>;
interface OrderRow {
  id: string;
  sortOrder: number;
}
const ORDERED = [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] as const;

/** 並べ直したあとの順。日付の無いもの (リンクなど) は、今の順のまま後ろに */
async function reorderPlan(tx: TransactionClient, ctx: OpContext, i: ReorderInput) {
  assertSeen(ctx, "dossiers", [i.dossierId]);
  const d = await editableDossier(tx, ctx.user, i.dossierId);
  const now = await tx.dossierItem.findMany({ where: { dossierId: d.id }, orderBy: [...ORDERED], select: { id: true, sortOrder: true, assetId: true, caption: true, externalUrl: true, asset: { select: { title: true, canonicalDate: true } } } });
  // 素材が見えない行は、RLS で書き換えられない。一部だけ動かすと並びが崩れる
  if (now.some((r) => r.assetId && !r.asset)) throw new OpError("ここでは見えない素材が入っているので、並べ替えられません。作業台の「素材の整理」で並べ替えてもらってください");
  const nameOf = (r: (typeof now)[number]) => r.asset?.title || r.caption || r.externalUrl || "(題名なし)";
  let next: typeof now;
  if (i.itemIds) {
    const byId = new Map(now.map((r) => [r.id, r]));
    const moving = i.itemIds.map((id) => byId.get(id));
    if (moving.some((r) => !r) || (i.afterItemId && !byId.has(i.afterItemId))) throw new OpError("その企画に無いものが混ざっています。read_dossier で読み直してください");
    if (i.to === "whole" && moving.length !== now.length) throw new OpError(`企画には ${now.length} 件ありますが、渡されたのは ${moving.length} 件です。read_dossier の続き (from) まで読んで、全部を渡してください`);
    const rest = now.filter((r) => !i.itemIds!.includes(r.id));
    const at = i.to === "first" || i.to === "whole" ? 0 : i.to === "last" ? rest.length : rest.findIndex((r) => r.id === i.afterItemId) + 1;
    next = [...rest.slice(0, at), ...(moving as typeof now), ...rest.slice(at)];
  } else {
    const time = (r: (typeof now)[number]) => r.asset?.canonicalDate?.getTime() ?? null;
    next = [...now].sort((a, b) => {
      if (i.by === "title") return nameOf(a).localeCompare(nameOf(b), "ja", { numeric: true });
      const [x, y] = [time(a), time(b)];
      if (x === null || y === null) return Number(x === null) - Number(y === null);
      return i.by === "date_asc" ? x - y : y - x;
    });
  }
  // 1 枚を先頭に移すと、ほかも 1 つずつずれる。頼まれて動かした数で数える
  const shifted = next.filter((r, n) => now[n].id !== r.id).length;
  const moved = shifted && i.itemIds && i.to !== "whole" ? i.itemIds.length : shifted;
  return { dossier: d, now, next, moved, names: next.map(nameOf) };
}

/** まとめて 1 文で書く。1 件ずつだと、素材の多い企画で往復が重なる */
async function writeOrder(tx: TransactionClient, dossierId: string, rows: readonly OrderRow[]) {
  const n = await tx.$executeRaw`
    UPDATE "DossierItem" i SET "sortOrder" = v.o, "updatedAt" = NOW()
    FROM unnest(${rows.map((r) => r.id)}::text[], ${rows.map((r) => r.sortOrder)}::int[]) AS v(id, o)
    WHERE i.id = v.id AND i."dossierId" = ${dossierId}`;
  if (n !== rows.length) throw new OpError("並べ替えの途中で企画の中身が変わりました。もう一度頼んでください");
}

export const reorderDossierOp = defineOp({
  name: "dossier.reorder",
  tool: "reorder_dossier",
  label: "企画の中を並べ替える",
  risk: "undoable",
  roles: WRITERS,
  intents: ["reorder"],
  about: "dossier",
  notWhileWriting: true,
  step: "企画の中を並べ替えています",
  description: "企画に入っているものを並べ替える。「日付順に」なら by、「この写真を一番上に」なら itemIds (先に read_dossier で itemId を見る) と to。ほかの順番 (話の流れなど) なら、全部の itemIds を並べたい順に渡して to を whole にする。",
  input: REORDER_INPUT,
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    return i;
  },
  // 動く数は、並べてみないと分からない (run で数える)
  count: () => 0,
  async bulk(ctx, i): Promise<CardDraft> {
    const { dossier, now, moved, names } = await withSession(ctx.user, (tx) => reorderPlan(tx, ctx, i));
    if (!moved) throw new OpError("もう、その順に並んでいます");
    return {
      title: `企画の中の ${moved} 件を並べ替えますか？`,
      button: "並べ替える",
      rows: [
        { label: "企画", lines: [dossier.title], strong: true },
        { label: "並べたあと", lines: [...names.slice(0, 10).map((t, n) => `${n + 1}. ${t}`), ...(names.length > 10 ? [`ほか ${names.length - 10} 件`] : [])] },
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: hrefOf(dossier.id),
      state: { now: now.map((r) => r.id) },
    };
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      await lockDossier(tx, i.dossierId);
      const { dossier, now, next, moved, names } = await reorderPlan(tx, ctx, i);
      if (!moved) return { ok: true, moved: 0, note: "もう、その順に並んでいます" };
      if (moved > ctx.limit) throw new NeedsConfirm();
      await writeOrder(tx, dossier.id, next.map((r, sortOrder) => ({ id: r.id, sortOrder })));
      await ctx.record(tx, {
        summary: `企画「${dossier.title}」の中を並べ替えました\n${i.by ? { date_asc: "日付の古い順", date_desc: "日付の新しい順", title: "題名順" }[i.by] : `先頭は「${clip(names[0], 40)}」`}`,
        href: hrefOf(dossier.id),
        count: moved,
        before: { rows: now.map(({ id, sortOrder }) => ({ id, sortOrder })) },
        after: { dossierId: dossier.id, ids: next.map((r) => r.id) },
      });
      await audit(tx, ctx, "dossier.item.reorder", "Dossier", dossier.id, { moved });
      return { ok: true, moved, title: dossier.title, order: names.slice(0, 10) };
    });
  },
  async undo(tx, user, saved) {
    const { rows } = saved.before as { rows: OrderRow[] };
    const { dossierId, ids } = saved.after as { dossierId: string; ids: string[] };
    await lockDossier(tx, dossierId);
    await assertStillEditable(tx, user, dossierId);
    const now = await tx.dossierItem.findMany({ where: { dossierId }, orderBy: [...ORDERED], select: { id: true } });
    if (now.map((r) => r.id).join() !== ids.join()) throw new OpError("並べ替えたあとで、企画の中身か順番が変わっているので戻せません");
    await writeOrder(tx, dossierId, rows);
  },
});

// ---------- 共有 ----------

const MODES = ["private", "clearance"] as const satisfies readonly DossierAccessMode[];
const SHARE_INPUT = z
  .object({ dossierId: ID, view: z.enum(MODES).optional(), edit: z.enum(MODES).optional() })
  .refine((i) => i.view || i.edit, "view か edit を渡してください")
  .refine((i) => !(i.view === "private" && i.edit === "clearance"), "ほかの人が編集できるようにするには、見られるようにもしてください");
interface Sharing {
  viewMode: DossierAccessMode;
  editMode: DossierAccessMode;
}
const who = (mode: DossierAccessMode, level: ClearanceLevel) => (mode === "private" ? "作った人だけ" : `権限が「${CLEARANCE_LABELS[level]}」以上の全員`);

const widens = (from: Sharing, to: Sharing) => (["viewMode", "editMode"] as const).some((k) => from[k] === "private" && to[k] === "clearance");

async function sharePlan(tx: TransactionClient, ctx: OpContext, i: z.output<typeof SHARE_INPUT>) {
  assertSeen(ctx, "dossiers", [i.dossierId]);
  const d = await ownDossier(tx, ctx.user, i.dossierId);
  const before: Sharing = { viewMode: d.viewMode, editMode: d.editMode };
  // 見られない人が編集だけできる、という設定を作らない
  const viewMode = i.view ?? (i.edit === "clearance" ? "clearance" : d.viewMode);
  const editMode = viewMode === "private" ? "private" : (i.edit ?? d.editMode);
  const after: Sharing = { viewMode, editMode };
  const wider = widens(before, after);
  return { dossier: d, before, after, wider, same: before.viewMode === viewMode && before.editMode === editMode };
}

export const shareDossierOp = defineOp({
  name: "dossier.setSharing",
  tool: "set_dossier_sharing",
  label: "企画の共有設定を変える",
  risk: "undoable",
  roles: WRITERS,
  intents: ["share"],
  about: "dossier",
  notWhileWriting: true,
  step: "企画の共有設定を見ています",
  description:
    "企画をだれが見られるか (view)・編集できるか (edit) を変える。private = 作った人だけ、clearance = 企画の機密以上の権限がある全員。「自分だけにして」なら view を private に。作った人だけが変えられる。広げるときは確認カードになる。特定の 1 人だけに見せることはできない。",
  input: SHARE_INPUT,
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    return i;
  },
  count: () => 1,
  async bulk(ctx, i): Promise<CardDraft> {
    const { dossier: d, before, after, wider, same } = await withSession(ctx.user, (tx) => sharePlan(tx, ctx, i));
    if (same) throw new OpError("もう、その設定です");
    const line = (k: keyof Sharing) => (before[k] === after[k] ? who(after[k], d.classification) : `${who(before[k], d.classification)} → ${who(after[k], d.classification)}`);
    return {
      title: `企画「${d.title}」の共有を${wider ? "広げ" : "変え"}ますか？`,
      button: wider ? "広げる" : "変える",
      rows: [
        { label: "見られる人", lines: [line("viewMode")], strong: true },
        { label: "編集できる人", lines: [line("editMode")], strong: true },
        ...(wider ? await exposedRow(d.id, d.classification) : []),
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: hrefOf(d.id),
      state: { before },
      exposes: wider,
    };
  },
  async run(ctx, i) {
    return withSession(ctx.user, async (tx) => {
      await lockDossier(tx, i.dossierId);
      const { dossier: d, before, after, wider, same } = await sharePlan(tx, ctx, i);
      if (same) return { ok: true, changed: false, note: "もう、その設定です" };
      if (wider && !ctx.confirmed) throw new NeedsConfirm();
      await tx.dossier.update({ where: { id: d.id }, data: after });
      await ctx.record(tx, {
        summary: `企画「${d.title}」の共有を変えました\n見られる人: ${who(after.viewMode, d.classification)} ／ 編集できる人: ${who(after.editMode, d.classification)}`,
        href: hrefOf(d.id),
        count: 1,
        before,
        after: { dossierId: d.id, classification: d.classification, ...after },
      });
      await audit(tx, ctx, "dossier.update", "Dossier", d.id, { ...after });
      return { ok: true, changed: true, view: who(after.viewMode, d.classification), edit: who(after.editMode, d.classification) };
    });
  },
  undoExposes: async (_user, saved) => widens(saved.after as Sharing, saved.before as Sharing),
  async undo(tx, user, saved) {
    const MODE = z.object({ viewMode: z.enum(MODES), editMode: z.enum(MODES) });
    const before = MODE.parse(saved.before);
    const { dossierId, ...after } = MODE.extend({ dossierId: z.string(), classification: z.enum(CLEARANCE_LEVELS) }).parse(saved.after);
    await lockDossier(tx, dossierId);
    const d = await tx.dossier.findUnique({ where: { id: dossierId } });
    if (!d || !canManageDossier(user, d)) throw new OpError("この企画の共有を変える権限がありません");
    const { count } = await tx.dossier.updateMany({ where: { id: dossierId, ...after }, data: before });
    if (!count) throw new OpError("変えたあとで共有設定か機密が変わっているので戻せません");
  },
});

/** 企画より機密が上の素材の、抜粋・見出し・メモ。素材が見えない人にも、これは見える */
async function exposedRow(dossierId: string, level: ClearanceLevel): Promise<CardRow[]> {
  const above = CLEARANCE_LEVELS.filter((l) => isAboveClearance(l, level));
  const n = above.length ? await prismaInternal.dossierItem.count({ where: { dossierId, asset: { classification: { in: above } } } }) : 0;
  return n ? [{ label: "気をつけること", lines: [`企画より機密が上の素材が ${n} 件あります。素材は見えませんが、抜粋・見出し・メモは見えます`], warn: true }] : [];
}

// ---------- 機密 ----------

export const setDossierClassificationOp = defineOp({
  name: "dossier.setClassification",
  tool: "prepare_dossier_classification",
  label: "企画の機密を変える",
  risk: "confirm",
  roles: WRITERS,
  intents: ["classify"],
  about: "dossier",
  notWhileWriting: true,
  step: "企画の機密を変えると何が起きるか確かめています",
  description: "企画の機密を変える確認カードを出す。public = 公開、internal = 一般、confidential = 限定、restricted = 極秘。中の素材の機密は変わらない。どの段かを頼んだ人が言わなければ聞く。作った人だけが変えられる。",
  input: z.object({ dossierId: ID, level: z.enum(CLEARANCE_LEVELS) }),
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    return i;
  },
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "dossiers", [i.dossierId]);
    const d = await withSession(ctx.user, (tx) => ownDossier(tx, ctx.user, i.dossierId));
    const label = CLEARANCE_LABELS[i.level];
    if (d.classification === i.level) throw new OpError(`もう「${label}」です`);
    if (isAboveClearance(i.level, await realClearance(ctx.user.id))) throw new OpError(`「${label}」にする権限がありません`);
    const up = isAboveClearance(i.level, d.classification);
    const hidden = isAboveClearance(i.level, ctx.user.clearance);
    return {
      title: `企画「${d.title}」の機密を「${label}」に${up ? "上げ" : "下げ"}ますか？`,
      button: `「${label}」にする`,
      rows: [
        { label: "機密", lines: [`${CLEARANCE_LABELS[d.classification]} → ${label}`], strong: true },
        { label: "見られる人", lines: [`${who(d.viewMode, d.classification)}${d.viewMode === "clearance" ? ` → ${who(d.viewMode, i.level)}` : "（変わりません）"}`] },
        ...(hidden ? [{ label: "変わること", lines: ["ふぃたんからは見えなくなります。元に戻すのは作業台の「素材の整理」です"] }] : []),
        ...(up || d.viewMode === "private" ? [] : await exposedRow(d.id, i.level)),
      ],
      note: "「元に戻す」はありません。中の素材の機密は変わりません。",
      href: hrefOf(d.id),
      state: { from: d.classification, viewMode: d.viewMode, editMode: d.editMode },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const s = draft.state as { from: ClearanceLevel } & Sharing;
    // カードを作り直すとき (押したとき) に、持ち主か・この段にする権限があるかを確かめてある
    await withSession({ ...ctx.user, clearance: await realClearance(ctx.user.id) }, async (tx) => {
      const { count } = await tx.dossier.updateMany({ where: { id: i.dossierId, ownerId: ctx.user.id, classification: s.from, viewMode: s.viewMode, editMode: s.editMode }, data: { classification: i.level } });
      if (!count) throw new CardStale();
      await tx.auditLog.create({ data: { actorId: ctx.user.id, action: "dossier.update", targetType: "Dossier", targetId: i.dossierId, metadata: { from: s.from, classification: i.level, via: "fitan" } } });
    });
    return { title: `企画の機密を「${CLEARANCE_LABELS[i.level]}」にしました`, rows: draft.rows.slice(0, 2), href: draft.href };
  },
});

// ---------- 削除 ----------

/** 「この企画を消して」「この企画、もういらないから消して」。「企画から消して」「企画の写真を消して」「企画に入れた動画を消して」は違う */
const ASKED_DELETE = /企画(?:「[^」]*」)?(?:そのもの|自体|ごと|全体)?[をはも、\s]*(?:もう)?(?:(?:いらな|要らな|不要|使わな)[^。\n、]{0,6}[、\s]*)?(?:全部|すべて|丸ごと)?(?:消[しすせそ]|削除)/;

/** 企画の中身の数。見えない素材に付いたメモも一緒に消えるので、数だけは全部を数える (題名は出さない) */
async function contentsOf(id: string) {
  const [d, written, links] = await Promise.all([
    prismaInternal.dossier.findUniqueOrThrow({
      where: { id },
      select: {
        updatedAt: true, summary: true,
        articles: { select: { shortId: true, title: true }, orderBy: { shortId: "asc" } },
        meetGreet: { select: { date: true } }, live: { select: { name: true } },
      },
    }),
    prismaInternal.dossierItem.count({ where: { dossierId: id, OR: [{ note: { not: "" } }, { excerpt: { not: "" } }] } }),
    prismaInternal.dossierItem.count({ where: { dossierId: id, kind: { not: "asset_ref" } } }),
  ]);
  const [items, places, watchNotes] = await Promise.all([
    prismaInternal.dossierItem.count({ where: { dossierId: id } }),
    prismaInternal.dossierPlaceCandidate.count({ where: { dossierId: id } }),
    prismaInternal.dossierWatchNote.count({ where: { dossierId: id } }),
  ]);
  return {
    memo: !!d.summary.trim(), articles: d.articles, meetGreet: d.meetGreet, live: d.live,
    state: { updatedAt: d.updatedAt.toISOString(), articles: d.articles.map((a) => a.shortId), items, written, links, places, watchNotes },
  };
}

export const deleteDossierOp = defineOp({
  name: "dossier.delete",
  tool: "prepare_dossier_delete",
  label: "企画を消す",
  risk: "confirm",
  roles: WRITERS,
  intents: ["remove"],
  about: "dossier",
  notWhileWriting: true,
  step: "企画を消すと何が起きるか確かめています",
  description: "企画そのものを消す確認カードを出す (中の素材は消えない)。頼んだ人が企画を「消して」「削除して」と言ったときだけ使う。企画から素材を外すのは remove_from_dossier。作った人だけが消せる。",
  input: z.object({ dossierId: ID }),
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    return i;
  },
  async prepare(ctx, i): Promise<CardDraft> {
    if (!ctx.confirmed && !ASKED_DELETE.test(askedPart(ctx.said))) throw new OpError("企画そのものを消すことは頼まれていません。何を消すのかを聞いてください");
    assertSeen(ctx, "dossiers", [i.dossierId]);
    const own = await withSession(ctx.user, (tx) => ownDossier(tx, ctx.user, i.dossierId));
    const { state, meetGreet, live, articles, memo } = await contentsOf(own.id);
    if (meetGreet) throw new OpError(`${meetGreet.date} のミーグリで使われている企画なので消せません。先にミーグリのほうを消してください (/meetgreets)`);
    if (live) throw new OpError(`ライブ「${live.name}」で使われている企画なので消せません。先にライブのほうを消してください (/lives/work)`);
    const line = (n: number, label: string) => (n ? [`${label} ${n} 件`] : []);
    const gone = [
      ...(memo ? ["企画のメモ"] : []),
      ...line(state.written, "素材に付けたメモ・抜粋"),
      ...line(state.links, "外部リンク・外部の画像"),
      ...line(state.places, "場所の候補"),
      ...line(state.watchNotes, "見返しメモ"),
    ];
    return {
      title: "この企画を消しますか？",
      button: "企画を消す",
      rows: [
        { label: "企画", lines: [own.title], strong: true },
        ...(gone.length ? [{ label: "一緒に消えるもの", lines: gone, warn: true }] : []),
        ...(articles.length ? [{ label: "記事とのつながり", lines: [...titleLines(articles.map((a) => `「${a.title}」`), 5), "記事は残りますが、作業台で素材と並べて直せなくなります"], warn: true }] : []),
        { label: "残るもの", lines: [`中に入っている ${state.items - state.links} 件の素材そのものは消えません`] },
      ],
      note: "「元に戻す」はありません。",
      href: hrefOf(own.id),
      state,
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    await withSession(ctx.user, async (tx) => {
      // 企画の行を握ると、中に足すことはもうできない。カードを作り直したあとに増えたものを、黙って消さない
      await lockDossier(tx, i.dossierId);
      const d = await ownDossier(tx, ctx.user, i.dossierId);
      if (JSON.stringify((await contentsOf(d.id)).state) !== JSON.stringify(draft.state)) throw new CardStale();
      await tx.dossier.delete({ where: { id: d.id } });
      await tx.auditLog.create({ data: { actorId: ctx.user.id, action: "dossier.delete", targetType: "Dossier", targetId: d.id, metadata: { title: d.title, via: "fitan" } } });
    });
    return { title: "企画を消しました", rows: draft.rows.slice(0, 1), href: "/studio" };
  },
});
