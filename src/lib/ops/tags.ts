import * as z from "zod";
import type { Entity } from "@prisma/client";
import { prismaInternal, withSession, type TransactionClient } from "@/lib/db";
import { clearNinaAbsentIfLinking } from "@/lib/domain/nina-appearance";
import { backupAssetToDrive } from "@/lib/drive";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { runLater } from "@/lib/run-later";
import { normalizeText } from "@/lib/utils";
import { assertSeen, defineOp, OpError, titleLines, type CardDraft, type OpContext } from "./define";
import { namesTitle } from "./picked";
import { ASSET_IDS, audit, visibleAssets, WRITERS } from "./write";

/**
 * 素材のタグ・人の付け外し。すぐ戻せるので 20 件までは聞かずにし、超えるときは確認カード。
 * 件数は 素材 × 名前 で数える。場所 (聖地) は Place と対なので、ここでは触らない。
 */
const INPUT = z.object({
  assetIds: ASSET_IDS,
  names: z.array(z.string().trim().min(1).max(60)).min(1).max(5).transform((n) => [...new Set(n)]),
  type: z.enum(["tag", "person"]).default("tag"),
});
type Input = z.output<typeof INPUT>;
const count = (i: Input) => i.assetIds.length * i.names.length;
const TYPE_LABEL = { tag: "タグ", person: "人" } as const;
const quoted = (names: readonly string[]) => names.map((n) => `「${n}」`).join("");
const key = (s: string) => normalizeText(s).replace(/\s+/g, "");

/** タグは、頼んだ人が言った名前だけ。前の話や素材の文から取ったタグを付けない */
function assertNamed(ctx: OpContext, i: Input) {
  if (ctx.confirmed || i.type !== "tag" || /(?:その|この|さっきの|同じ|前の|上の)タグ/.test(ctx.said)) return;
  const unsaid = i.names.filter((n) => !namesTitle(ctx.said, n, 2));
  if (unsaid.length) throw new OpError(`頼んだ人が言っていないタグです: ${unsaid.join("、")}。どのタグか聞いてください`);
}

/** 名前 → 今あるエンティティ。空白・全角半角の違いと別名も同じとみなす (別のタグを増やさない) */
async function findEntities(tx: TransactionClient, i: Input): Promise<Map<string, Entity>> {
  const all = await tx.entity.findMany({ where: { type: i.type }, orderBy: { createdAt: "asc" } });
  const aliases = (e: Entity) => (Array.isArray(e.aliases) ? e.aliases.filter((a): a is string => typeof a === "string") : []);
  return new Map(
    i.names.flatMap((name) => {
      const k = key(name);
      const hit = all.find((e) => e.canonicalName === name) ?? all.find((e) => key(e.canonicalName) === k) ?? all.find((e) => aliases(e).some((a) => key(a) === k));
      return hit ? [[name, hit] as const] : [];
    }),
  );
}

const LINK = { id: true, assetId: true, entityId: true, roleLabel: true } as const;
interface LinkRow {
  id: string;
  assetId: string;
  entityId: string;
  roleLabel: string | null;
}

/** Drive の控え (メタデータ) は画面と同じく更新する。応答を待たせない */
export function backupLater(assetIds: readonly string[]) {
  runLater(async () => {
    for (const id of new Set(assetIds)) {
      await backupAssetToDrive(id).catch((e: unknown) => console.error("[fitan] Drive の控えを更新できませんでした", e instanceof Error ? e.message : e));
    }
  });
}

/** 件数が多いときのカード。すでに付いている・付いていない分を数えておき、押すまでに変わったら出し直す */
async function bulkCard(ctx: OpContext, i: Input, adding: boolean): Promise<CardDraft> {
  assertSeen(ctx, "assets", i.assetIds);
  return withSession(ctx.user, async (tx) => {
    const assets = await visibleAssets(tx, i.assetIds);
    const found = await findEntities(tx, i);
    const links = await tx.assetEntity.count({ where: { assetId: { in: i.assetIds }, entityId: { in: [...found.values()].map((e) => e.id) } } });
    const change = adding ? count(i) - links : links;
    if (change === 0) throw new OpError(adding ? "もう全部に付いています" : "どれにも付いていません");
    const label = TYPE_LABEL[i.type];
    return {
      title: `${assets.length} 件の素材${adding ? "に" : "から"}${label}を${adding ? "付け" : "外し"}ますか？`,
      button: adding ? "付ける" : "外す",
      rows: [
        { label, lines: i.names.map((n) => found.get(n)?.canonicalName ?? `${n}${adding ? "（新しく作る）" : "（まだ無い）"}`), strong: true },
        { label: "変わる数", lines: [`${change} か所${change < count(i) ? `（${count(i) - change} か所は${adding ? "もう付いている" : "付いていない"}）` : ""}`] },
        { label: "素材", lines: titleLines(assets.map((a) => a.title || "(題名なし)")) },
      ],
      note: "押したあとも「元に戻す」で戻せます。",
      href: null,
      state: { change, assetIds: i.assetIds },
    };
  });
}

export const addTagsOp = defineOp({
  name: "asset.addTags",
  tool: "add_tags",
  label: "素材にタグ・人を付ける",
  risk: "undoable",
  roles: WRITERS,
  intents: ["tag"],
  notWhileWriting: true,
  step: "タグを付けています",
  description:
    "素材にタグ (type: tag) か、写っている・関係する人 (type: person) を付ける。頼んだ人が「タグを付けて」「紐づけて」と言ったときだけ使う。" +
    "names は頼んだ人が言った名前だけ (自分で考えたタグを足さない)。無いタグは新しく作る。人は登録済みの名前だけ。",
  input: INPUT,
  count,
  async resolve(ctx, i) {
    assertNamed(ctx, i);
    return i;
  },
  bulk: (ctx, i) => bulkCard(ctx, i, true),
  async run(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    const result = await withSession(ctx.user, async (tx) => {
      const assets = await visibleAssets(tx, i.assetIds);
      const found = await findEntities(tx, i);
      const missing = i.names.filter((n) => !found.has(n));
      if (missing.length && i.type === "person") throw new OpError(`登録されていない人です: ${missing.join("、")}。エンティティの画面で登録してから頼んでください`);
      const created: string[] = [];
      for (const name of missing) {
        const e = await tx.entity.create({ data: { type: "tag", canonicalName: name, normalizedName: normalizeText(name) } });
        found.set(name, e);
        created.push(e.id);
      }
      const entityIds = [...new Set([...found.values()].map((e) => e.id))];
      const nina = entityIds.includes(NINA_ENTITY_ID);
      const absent = nina ? await tx.asset.findMany({ where: { id: { in: i.assetIds }, ninaAbsent: true }, select: { id: true } }) : [];
      const links = await tx.assetEntity.createManyAndReturn({
        data: assets.flatMap((a) => entityIds.map((entityId) => ({ assetId: a.id, entityId }))),
        skipDuplicates: true,
        select: LINK,
      });
      if (links.length === 0) return { ok: true, added: 0, note: "もう全部に付いています" };
      // 坂井新奈を付けたら「出ていない」を外す (画面と同じ)
      for (const a of absent) await clearNinaAbsentIfLinking(tx, a.id, entityIds);
      const names = [...new Set([...found.values()].map((e) => e.canonicalName))];
      const touched = [...new Set(links.map((l) => l.assetId))];
      await ctx.record(tx, {
        summary: `${touched.length} 件に${quoted(names)}を付けました${created.length ? "\nはじめてのタグなので、新しく作りました" : ""}`,
        href: touched.length === 1 ? `/assets/${touched[0]}` : `/entities/${entityIds[0]}`,
        count: links.length,
        before: { ninaAbsent: absent.map((a) => a.id) },
        after: { links, createdEntityIds: created },
      });
      await audit(tx, ctx, "entity.add_to_asset", "AssetEntity", touched[0], { assetIds: touched, entityIds });
      return { ok: true, added: links.length, assets: touched.length, names, touched };
    });
    if ("touched" in result && result.touched) backupLater(result.touched);
    return { ...result, touched: undefined };
  },
  async undo(tx, _user, saved) {
    const { links, createdEntityIds } = saved.after as { links: LinkRow[]; createdEntityIds: string[] };
    const { ninaAbsent } = saved.before as { ninaAbsent: string[] };
    const ids = links.map((l) => l.id);
    const now = await tx.assetEntity.findMany({ where: { id: { in: ids } }, select: LINK });
    if (now.some((l) => l.roleLabel !== null)) throw new OpError("付けたあとで役割が書き足されているので戻せません。素材の画面で直してください");
    await tx.assetEntity.deleteMany({ where: { id: { in: now.map((l) => l.id) } } });
    if (ninaAbsent.length) {
      await tx.asset.updateMany({ where: { id: { in: ninaAbsent }, entities: { none: { entityId: NINA_ENTITY_ID } } }, data: { ninaAbsent: true } });
    }
    // この頼みで作ったタグは、ほかで使われていなければ消す。見えない機密の素材で使われていないかも数える
    for (const id of createdEntityIds) {
      const e = await prismaInternal.entity.findUnique({
        where: { id },
        select: { description: true, tagGroup: true, aliases: true, _count: { select: { testimonials: true, lives: true, facePredicted: true, faceConfirmed: true } } },
      });
      const elsewhere = await prismaInternal.assetEntity.count({ where: { entityId: id, id: { notIn: ids } } });
      const untouched = e && elsewhere === 0 && e.description === "" && e.tagGroup === null && JSON.stringify(e.aliases) === "[]" && Object.values(e._count).every((n) => n === 0);
      if (untouched) await tx.entity.delete({ where: { id } });
    }
    backupLater(links.map((l) => l.assetId));
  },
});

export const removeTagsOp = defineOp({
  name: "asset.removeTags",
  tool: "remove_tags",
  label: "素材からタグ・人を外す",
  risk: "undoable",
  roles: WRITERS,
  intents: ["remove"],
  notWhileWriting: true,
  step: "タグを外しています",
  description: "素材からタグ (type: tag) か人 (type: person) を外す。頼んだ人が「タグを外して」と言ったときだけ使う。企画から素材を外すのは remove_from_dossier。",
  input: INPUT,
  count,
  async resolve(ctx, i) {
    assertNamed(ctx, i);
    return i;
  },
  bulk: (ctx, i) => bulkCard(ctx, i, false),
  async run(ctx, i) {
    assertSeen(ctx, "assets", i.assetIds);
    const result = await withSession(ctx.user, async (tx) => {
      await visibleAssets(tx, i.assetIds);
      const found = await findEntities(tx, i);
      const missing = i.names.filter((n) => !found.has(n));
      if (missing.length) throw new OpError(`その名前の${TYPE_LABEL[i.type]}はありません: ${missing.join("、")}`);
      const rows = await tx.assetEntity.findMany({ where: { assetId: { in: i.assetIds }, entityId: { in: [...found.values()].map((e) => e.id) } } });
      if (rows.length === 0) return { ok: true, removed: 0, note: "どれにも付いていません" };
      if (rows.some((r) => r.roleLabel === "author")) throw new OpError("ブログ・トークを書いた人の紐づけは、ここでは外せません。素材の編集画面で外してください");
      await tx.assetEntity.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
      const touched = [...new Set(rows.map((r) => r.assetId))];
      const names = [...new Set([...found.values()].map((e) => e.canonicalName))];
      await ctx.record(tx, {
        summary: `${touched.length} 件から${quoted(names)}を外しました`,
        href: touched.length === 1 ? `/assets/${touched[0]}` : `/entities/${rows[0].entityId}`,
        count: rows.length,
        before: { rows },
        after: { linkIds: rows.map((r) => r.id) },
      });
      await audit(tx, ctx, "entity.remove_from_asset", "AssetEntity", touched[0], { assetIds: touched, entityIds: [...new Set(rows.map((r) => r.entityId))] });
      return { ok: true, removed: rows.length, assets: touched.length, names, touched };
    });
    if ("touched" in result && result.touched) backupLater(result.touched);
    return { ...result, touched: undefined };
  },
  async undo(tx, _user, saved) {
    const { rows } = saved.before as { rows: (LinkRow & { createdAt: string })[] };
    const assetIds = [...new Set(rows.map((r) => r.assetId))];
    const entityIds = [...new Set(rows.map((r) => r.entityId))];
    const [assets, entities, back, absent] = await Promise.all([
      tx.asset.count({ where: { id: { in: assetIds } } }),
      tx.entity.count({ where: { id: { in: entityIds } } }),
      tx.assetEntity.findMany({ where: { OR: rows.map((r) => ({ assetId: r.assetId, entityId: r.entityId })) }, select: LINK }),
      entityIds.includes(NINA_ENTITY_ID) ? tx.asset.count({ where: { id: { in: assetIds }, ninaAbsent: true } }) : 0,
    ]);
    if (assets !== assetIds.length) throw new OpError("素材がもう無いか、見られなくなっているので戻せません");
    if (entities !== entityIds.length) throw new OpError("外したタグがもう無いので戻せません");
    if (back.length) throw new OpError("外したあとで付け直されているので戻せません");
    if (absent) throw new OpError("外したあとで「坂井新奈は出ていない」にされているので戻せません");
    await tx.assetEntity.createMany({ data: rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt) })) });
    backupLater(assetIds);
  },
});
