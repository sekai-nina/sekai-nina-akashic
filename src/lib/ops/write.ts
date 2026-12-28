import * as z from "zod";
import { DossierKind, Prisma, type DossierItem } from "@prisma/client";
import { withSession, type TransactionClient } from "@/lib/db";
import { canEditDossier, canManageDossier } from "@/lib/auth/dossier-permissions";
import { isAboveClearance } from "@/lib/classification";
import { ClipInputError } from "@/lib/clips/errors";
import { createClip, createMessageClip } from "@/lib/domain/clips";
import { nextSortOrder } from "@/lib/domain/dossiers";
import { locateExcerpt } from "@/lib/meetgreet/excerpt";
import { isLeftover, pointsBack, pointsTarget } from "./picked";
import { assertSeen, defineOp, ID, NeedsConfirm, OpError, titleLines, type CardDraft, type OpContext, type OpUser, type WriteContext } from "./define";
import { dossierWhere } from "./read";

/**
 * すぐ戻せる変更 (docs/fitan-pane-design.md の ②)。
 *
 * どれも `toAiUser` で上限を下げた「頼んだ人」で動く。企画の持ち主・共有設定の判定は、画面と同じ `canEditDossier`。
 * 「元に戻す」は、あとで変わっていないことを同じトランザクションで確かめてから戻す。
 */

export const WRITERS = ["admin", "member"] as const;
export const ASSET_IDS = z.array(ID).min(1).max(100).transform((ids) => [...new Set(ids)]);

const ACCESS = { id: true, title: true, ownerId: true, classification: true, viewMode: true, editMode: true, kind: true } as const;

/** 書き換えてよい企画か。見えない・クリップの置き場・編集できない企画は断る */
export async function editableDossier(tx: TransactionClient, user: OpUser, id: string) {
  const d = await tx.dossier.findFirst({ where: { ...dossierWhere(user), id }, select: ACCESS });
  if (!d) throw new OpError("その企画は見つからないか、ここでは変えられません");
  if (!canEditDossier(user, d)) throw new OpError(`企画「${d.title}」を変える権限がありません`);
  return d;
}

export async function visibleAssets(tx: TransactionClient, assetIds: string[]) {
  const assets = await tx.asset.findMany({ where: { id: { in: assetIds } }, select: { id: true, title: true, classification: true } });
  if (assets.length !== assetIds.length) throw new OpError("見つからないか、ここでは使えない素材が混ざっています");
  const byId = new Map(assets.map((a) => [a.id, a]));
  return assetIds.map((id) => byId.get(id)!);
}

async function insertAssets(
  tx: TransactionClient,
  user: OpUser,
  dossier: { id: string; title: string; classification: string },
  assets: Awaited<ReturnType<typeof visibleAssets>>,
) {
  if (assets.some((a) => isAboveClearance(a.classification, dossier.classification))) {
    throw new OpError(`企画「${dossier.title}」より機密が上の素材が混ざっているので入れられません`);
  }
  const sortOrder = await nextSortOrder(tx, dossier.id);
  const rows = await tx.dossierItem.createManyAndReturn({
    data: assets.map((a, n) => ({ dossierId: dossier.id, kind: "asset_ref" as const, assetId: a.id, caption: a.title, createdById: user.id, sortOrder: sortOrder + n })),
    select: { id: true, assetId: true, caption: true },
  });
  return rows;
}

const AddedItems = z.array(z.object({ id: z.string(), assetId: z.string().nullable(), caption: z.string() }));

/** 入れた行を、そのままなら消す。人が抜粋・メモを足していたら消さない */
async function deleteAddedItems(tx: TransactionClient, dossierId: string, items: z.infer<typeof AddedItems>) {
  const now = await tx.dossierItem.findMany({ where: { id: { in: items.map((i) => i.id) } } });
  const saved = new Map(items.map((i) => [i.id, i]));
  const changed = now.filter((r) => {
    const s = saved.get(r.id)!;
    return r.dossierId !== dossierId || r.assetId !== s.assetId || r.caption !== s.caption || r.note !== "" || r.excerpt !== "" || r.clipGroupId !== null;
  });
  if (changed.length) throw new OpError(`入れたあとで ${changed.length} 件が書き換えられているので戻せません。画面で確かめてください`);
  await tx.dossierItem.deleteMany({ where: { id: { in: now.map((r) => r.id) }, dossierId } });
}

/** 企画の行を握る。戻している間に、ほかの人が素材を足せないようにする */
export async function lockDossier(tx: TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "Dossier" WHERE id = ${id} FOR UPDATE`;
}

const href = (dossierId: string) => `/studio/${dossierId}`;

/** 20 件を超えるときの確認カードの共通部分 */
function bulkCard(title: string, button: string, dossier: string, assets: readonly { id: string; title: string }[], extra: { to: string | null; state?: object; rows?: CardDraft["rows"] }): CardDraft {
  return {
    title,
    button,
    rows: [{ label: "企画", lines: [dossier], strong: true }, ...(extra.rows ?? []), { label: "素材", lines: titleLines(assets.map((a) => a.title || "(題名なし)")) }],
    note: "押したあとも「元に戻す」で戻せます。",
    href: extra.to,
    state: { assetIds: assets.map((a) => a.id), ...extra.state },
  };
}

/** 画面に企画が開いているのに、頼んだ人が言っていない別の企画を変えようとしたら断る */
export function assertDossierAsked(ctx: OpContext, id: string) {
  const title = ctx.seen.dossiers.get(id)?.title ?? "";
  if (ctx.confirmed || pointsTarget(ctx.pointed, ctx.said, "dossiers", id, title)) return;
  throw new OpError("頼んだ人が言っていない企画です。いま開いている企画でなければ、企画の題名を書いてどれか聞いてください");
}

/** ふぃたんが作った企画を、作ったときのままなら消してよい。`itemIds` は一緒に入れた行。企画の行を握る */
export async function assertUntouchedDossier(tx: TransactionClient, user: OpUser, id: string, title: string, itemIds: readonly string[]) {
  await lockDossier(tx, id);
  const d = await tx.dossier.findUnique({
    where: { id },
    select: {
      ...ACCESS, summary: true, articleTemplate: true,
      items: { select: { id: true } },
      _count: { select: { placeCandidates: true, articles: true, watchNotes: true } },
      meetGreet: { select: { id: true } },
      live: { select: { id: true } },
    },
  });
  if (!d) throw new OpError("この企画はもうありません");
  if (!canManageDossier(user, d)) throw new OpError("この企画を消す権限がありません");
  const mine = new Set(itemIds);
  const touched =
    d.title !== title || d.summary !== "" || d.viewMode !== "private" || d.editMode !== "private" || d.articleTemplate !== null ||
    d.items.some((x) => !mine.has(x.id)) || d._count.placeCandidates + d._count.articles + d._count.watchNotes > 0 || !!d.meetGreet || !!d.live;
  if (touched) throw new OpError("作ったあとで企画の中身が変わっているので戻せません。消すときは企画の画面から消してください");
}

/** 自分の企画に、同じ題のものがもうあるか */
const sameTitle = (user: OpUser, title: string) => withSession(user, async (tx) => (await tx.dossier.count({ where: { ownerId: user.id, title } })) > 0);

export const createDossierOp = defineOp({
  name: "dossier.create",
  tool: "create_dossier",
  label: "企画を作る",
  risk: "undoable",
  roles: WRITERS,
  intents: ["create"],
  step: "企画を作っています",
  description:
    "新しい企画を作る。assetIds を渡すと、作ってそのまま素材も入れる。頼んだ人が「新しい企画を作って」と言ったときだけ使う。" +
    "似た題名の企画が無いか、先に list_dossiers で確かめる。",
  input: z.object({ title: z.string().trim().min(1).max(80), assetIds: ASSET_IDS.optional() }),
  count: (i) => Math.max(1, i.assetIds?.length ?? 0),
  async resolve(ctx, i) {
    // 「新しい企画を作って」だけなら、前の話で見せた素材は入れない
    const asked = /入れ|いれて|足し|たして|追加|加え|まとめ/.test(ctx.said);
    const assetIds = i.assetIds?.filter((id) => {
      const a = ctx.seen.assets.get(id);
      return !a || asked || !isLeftover(ctx.pointed, id, a) || pointsBack(ctx.said, a.title);
    });
    return { ...i, assetIds: assetIds?.length ? assetIds : undefined };
  },
  async bulk(ctx, i) {
    const ids = i.assetIds ?? [];
    assertSeen(ctx, "assets", ids);
    const assets = await withSession(ctx.user, (tx) => visibleAssets(tx, ids));
    const twin = await sameTitle(ctx.user, i.title);
    const rows: CardDraft["rows"] = twin ? [{ label: "気をつけること", lines: ["同じ題の企画が、もうあります"], warn: true }] : [];
    // 素材が無いのは、Discord で題がはっきりしなかったときと、同じ題の企画がもうあるとき
    if (!assets.length) return { title: "新しい企画を作りますか？", button: "作る", rows: [{ label: "企画", lines: [`${i.title}（新しく作る）`], strong: true }, ...rows], note: "押したあとも「元に戻す」で戻せます。", href: null, state: { title: i.title, twin } };
    return bulkCard(`新しい企画を作って ${assets.length} 件入れますか？`, "作って入れる", `${i.title}（新しく作る）`, assets, { to: null, rows, state: { twin } });
  },
  async run(ctx, i) {
    const ids = i.assetIds ?? [];
    assertSeen(ctx, "assets", ids);
    // 途中で止まって頼み直したときに、同じ企画を 2 つ作らない
    if (!ctx.confirmed && (await sameTitle(ctx.user, i.title))) throw new NeedsConfirm();
    const d = await withSession(ctx.user, async (tx) => {
      const assets = ids.length ? await visibleAssets(tx, ids) : [];
      // 画面の「新しい企画」と同じ既定 (自分だけ・internal)
      const dossier = await tx.dossier.create({
        data: { ownerId: ctx.user.id, title: i.title, classification: ctx.user.clearance === "public" ? "public" : "internal" },
        select: ACCESS,
      });
      const items = assets.length ? await insertAssets(tx, ctx.user, dossier, assets) : [];
      await ctx.record(tx, {
        summary: items.length ? `企画「${dossier.title}」を作って ${items.length} 件入れました` : `企画「${dossier.title}」を作りました`,
        href: href(dossier.id),
        count: Math.max(1, items.length),
        after: { dossierId: dossier.id, title: dossier.title, items },
      });
      await audit(tx, ctx, "dossier.create", "Dossier", dossier.id, { title: dossier.title, assetIds: ids });
      return dossier;
    });
    ctx.seen.dossiers.set(d.id, { title: d.title });
    return { ok: true, dossierId: d.id, title: d.title, added: ids.length };
  },
  async undo(tx, user, saved) {
    const s = z.object({ dossierId: z.string(), title: z.string(), items: AddedItems }).parse(saved.after);
    await assertUntouchedDossier(tx, user, s.dossierId, s.title, s.items.map((x) => x.id));
    if (s.items.length) await deleteAddedItems(tx, s.dossierId, s.items);
    await tx.dossier.delete({ where: { id: s.dossierId } });
  },
});

/** 入れる先の企画と、まだ入っていない素材 */
async function freshAssets(tx: TransactionClient, user: OpUser, i: { dossierId: string; assetIds: string[] }) {
  const dossier = await editableDossier(tx, user, i.dossierId);
  const assets = await visibleAssets(tx, i.assetIds);
  const already = await tx.dossierItem.findMany({
    where: { dossierId: dossier.id, assetId: { in: i.assetIds }, excerpt: "" },
    select: { assetId: true },
  });
  const has = new Set(already.map((x) => x.assetId));
  return { dossier, has, fresh: assets.filter((a) => !has.has(a.id)) };
}

export const addAssetsOp = defineOp({
  name: "dossier.addAssets",
  tool: "add_to_dossier",
  label: "企画に素材を入れる",
  risk: "undoable",
  roles: WRITERS,
  intents: ["add"],
  step: "企画に入れています",
  description:
    "今ある企画に素材を入れる。頼んだ人が「入れて」「足して」と言ったときだけ使う。すでに入っているものは飛ばす。" +
    "どの企画か 1 つに決められないときは、入れずに候補を出して聞く。",
  input: z.object({ dossierId: ID, assetIds: ASSET_IDS }),
  count: (i) => i.assetIds.length,
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    return i;
  },
  async bulk(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    return withSession(ctx.user, async (tx) => {
      const { dossier, fresh, has } = await freshAssets(tx, ctx.user, i);
      if (fresh.length === 0) throw new OpError(`もう全部、企画「${dossier.title}」に入っています`);
      return bulkCard(`企画に ${fresh.length} 件入れますか？`, `${fresh.length} 件入れる`, dossier.title, fresh, {
        to: href(dossier.id),
        rows: has.size ? [{ label: "飛ばすもの", lines: [`もう入っている ${has.size} 件`] }] : [],
      });
    });
  },
  async run(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    return withSession(ctx.user, async (tx) => {
      const { dossier, fresh, has } = await freshAssets(tx, ctx.user, i);
      if (fresh.length === 0) return { ok: true, added: 0, alreadyIn: has.size, title: dossier.title };
      const items = await insertAssets(tx, ctx.user, dossier, fresh);
      await ctx.record(tx, {
        summary: `企画「${dossier.title}」に ${items.length} 件入れました`,
        href: href(dossier.id),
        count: items.length,
        after: { dossierId: dossier.id, items },
      });
      await audit(tx, ctx, "dossier.item.add", "Dossier", dossier.id, { assetIds: fresh.map((a) => a.id) });
      return { ok: true, added: items.length, alreadyIn: has.size, title: dossier.title };
    });
  },
  async undo(tx, user, saved) {
    const s = z.object({ dossierId: z.string(), items: AddedItems }).parse(saved.after);
    await lockDossier(tx, s.dossierId);
    await assertStillEditable(tx, user, s.dossierId);
    await deleteAddedItems(tx, s.dossierId, s.items);
  },
});

export const removeAssetsOp = defineOp({
  name: "dossier.removeAssets",
  tool: "remove_from_dossier",
  label: "企画から素材を外す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["remove"],
  step: "企画から外しています",
  description:
    "企画から素材を外す (素材そのものは消えない)。頼んだ人が「外して」と言ったときだけ使う。同じ素材の抜粋が複数入っていれば、まとめて外れる。",
  input: z.object({ dossierId: ID, assetIds: ASSET_IDS }),
  count: (i) => i.assetIds.length,
  async resolve(ctx, i) {
    assertDossierAsked(ctx, i.dossierId);
    return i;
  },
  async bulk(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    return withSession(ctx.user, async (tx) => {
      const dossier = await editableDossier(tx, ctx.user, i.dossierId);
      const assets = await visibleAssets(tx, i.assetIds);
      const rows = await tx.dossierItem.findMany({ where: { dossierId: dossier.id, assetId: { in: i.assetIds } }, orderBy: { sortOrder: "asc" }, select: { id: true, assetId: true, excerpt: true } });
      if (rows.length === 0) throw new OpError(`企画「${dossier.title}」には入っていません`);
      const excerpts = rows.filter((r) => r.excerpt !== "").length;
      return bulkCard(`企画から ${rows.length} 件外しますか？`, `${rows.length} 件外す`, dossier.title, assets.filter((a) => rows.some((r) => r.assetId === a.id)), {
        to: href(dossier.id),
        rows: excerpts ? [{ label: "抜粋", lines: [`このうち ${excerpts} 件は、抜粋が付いています`] }] : [],
        state: { rows: rows.map((r) => r.id) },
      });
    });
  },
  async run(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    return withSession(ctx.user, async (tx) => {
      const dossier = await editableDossier(tx, ctx.user, i.dossierId);
      await visibleAssets(tx, i.assetIds);
      const rows = await tx.dossierItem.findMany({ where: { dossierId: dossier.id, assetId: { in: i.assetIds } }, orderBy: { sortOrder: "asc" } });
      if (rows.length === 0) return { ok: true, removed: 0, title: dossier.title };
      // 同じ素材の抜粋がいくつも入っていると、頼まれた数より多く外れる
      if (rows.length > ctx.limit) throw new NeedsConfirm();
      await tx.dossierItem.deleteMany({ where: { id: { in: rows.map((r) => r.id) }, dossierId: dossier.id } });
      await ctx.record(tx, {
        summary: `企画「${dossier.title}」から ${rows.length} 件外しました`,
        href: href(dossier.id),
        count: rows.length,
        before: { rows },
        after: { dossierId: dossier.id, itemIds: rows.map((r) => r.id) },
      });
      await audit(tx, ctx, "dossier.asset.remove", "Dossier", dossier.id, { assetIds: i.assetIds, count: rows.length });
      return { ok: true, removed: rows.length, title: dossier.title };
    });
  },
  async undo(tx, user, saved) {
    const { dossierId } = z.object({ dossierId: z.string() }).parse(saved.after);
    const rows = (saved.before as { rows: DossierItem[] }).rows;
    await lockDossier(tx, dossierId);
    await assertStillEditable(tx, user, dossierId);
    const assetIds = [...new Set(rows.flatMap((r) => (r.assetId ? [r.assetId] : [])))];
    const [assets, back, creators] = await Promise.all([
      tx.asset.count({ where: { id: { in: assetIds } } }),
      tx.dossierItem.count({ where: { dossierId, assetId: { in: assetIds } } }),
      tx.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.createdById ? [r.createdById] : [])) } }, select: { id: true } }),
    ]);
    if (assets !== assetIds.length) throw new OpError("外した素材がもう無いか、見られなくなっているので戻せません");
    if (back > 0) throw new OpError("外したあとで同じ素材が入れ直されているので戻せません");
    const known = new Set(creators.map((u) => u.id));
    await tx.dossierItem.createMany({
      data: rows.map((r): Prisma.DossierItemCreateManyInput => ({ ...r, createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt), createdById: r.createdById && known.has(r.createdById) ? r.createdById : null })),
    });
  },
});

export const createClipOp = defineOp({
  name: "clip.create",
  tool: "create_clip",
  label: "クリップする",
  risk: "undoable",
  roles: WRITERS,
  intents: ["clip"],
  step: "クリップしています",
  description:
    "素材をクリップに入れる (あとで企画に振り分けるための置き場)。頼んだ人が「クリップして」と言ったときだけ使う。" +
    "2 件以上は 1 つのクリップにまとまる。note は頼んだ人が言ったメモだけを書く (無ければ書かない)。" +
    "quote は素材 1 件の本文の一部をそのまま抜くときだけ書く。",
  input: z.object({ assetIds: ASSET_IDS, note: z.string().trim().max(1_000).optional(), quote: z.string().trim().max(2_000).optional() }),
  count: (i) => i.assetIds.length,
  async bulk(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    const assets = await withSession(ctx.user, (tx) => visibleAssets(tx, i.assetIds));
    const card = bulkCard(`${assets.length} 件をクリップしますか？`, "クリップする", "", assets, { to: "/clips" });
    return { ...card, rows: [...(i.note ? [{ label: "メモ", lines: [i.note] }] : []), ...card.rows.filter((r) => r.label !== "企画")] };
  },
  async run(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    const auditMetadata = { via: "fitan", ...(ctx.operationId ? { operationId: ctx.operationId } : {}) };
    if (i.quote) {
      if (i.assetIds.length !== 1) throw new OpError("抜き出しは素材 1 件ずつです");
      const texts = await withSession(ctx.user, (tx) => tx.assetText.findMany({ where: { assetId: i.assetIds[0] }, select: { content: true } }));
      if (!texts.some((t) => locateExcerpt(t.content, i.quote!))) throw new OpError("その文は素材の本文にありません。本文のとおりに書いてください");
    }
    try {
      const ids = i.quote
        ? [(await createClip(ctx.user, { assetId: i.assetIds[0], note: i.note, excerpt: i.quote, auditMetadata })).id]
        : (await createMessageClip(ctx.user, { assetIds: i.assetIds, note: i.note, auditMetadata })).ids;
      await withSession(ctx.user, async (tx) => {
        const rows = await tx.dossierItem.findMany({ where: { id: { in: ids } }, select: CLIP_ROW });
        const title = ctx.seen.assets.get(i.assetIds[0])?.title ?? "";
        await ctx.record(tx, {
          summary: ids.length > 1 ? `${ids.length} 件を 1 つのクリップにしました` : `「${title}」をクリップしました`,
          href: "/clips",
          count: ids.length,
          after: { rows },
        });
      });
      return { ok: true, clipped: ids.length };
    } catch (e) {
      if (e instanceof ClipInputError) throw new OpError(e.message);
      throw e;
    }
  },
  async undo(tx, user, saved) {
    const rows = (saved.after as { rows: ClipRow[] }).rows;
    const pool = await tx.dossier.findFirst({ where: { kind: DossierKind.clips }, select: ACCESS });
    if (!pool || !canEditDossier(user, pool)) throw new OpError("クリップを消す権限がありません");
    const now = await tx.dossierItem.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: CLIP_ROW });
    const byId = new Map(now.map((r) => [r.id, r]));
    const same = (a: ClipRow, b: ClipRow | undefined) => !b || CLIP_KEYS.every((k) => a[k] === b[k]);
    if (!rows.every((r) => same(r, byId.get(r.id)))) throw new OpError("クリップしたあとで動かしたか書き換えているので戻せません");
    await tx.dossierItem.deleteMany({ where: { id: { in: now.map((r) => r.id) }, dossierId: pool.id } });
  },
});

const CLIP_ROW = { id: true, dossierId: true, assetId: true, note: true, excerpt: true, caption: true, clipGroupId: true } as const;
const CLIP_KEYS = Object.keys(CLIP_ROW) as (keyof typeof CLIP_ROW)[];
type ClipRow = Prisma.DossierItemGetPayload<{ select: typeof CLIP_ROW }>;

export async function assertStillEditable(tx: TransactionClient, user: OpUser, id: string) {
  const d = await tx.dossier.findUnique({ where: { id }, select: ACCESS });
  if (!d) throw new OpError("この企画はもうありません");
  if (!canEditDossier(user, d)) throw new OpError("この企画を変える権限がありません");
}

/** 画面と同じ記録を本人の操作として残し、ふぃたん経由の印と操作の番号を足す。確認カードから押したものは `confirm.ts` も記録するので、`operationId` は無くてよい */
export async function audit(tx: TransactionClient, ctx: OpContext & { operationId?: string }, action: string, targetType: string, targetId: string, metadata: object) {
  await tx.auditLog.create({
    data: { actorId: ctx.user.id, action, targetType, targetId, metadata: { ...metadata, via: "fitan", ...(ctx.operationId ? { operationId: ctx.operationId } : {}) } },
  });
}
