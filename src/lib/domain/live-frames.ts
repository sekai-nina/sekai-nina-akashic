/**
 * ライブ映像の衣装のコマ (docs/live-frames.md)。**スケッチの参照専用。**
 *
 * アセットにも企画の素材にもしないので、ギャラリー・関連メディア・記事の出典・公開サイト・公開 API には出ない。
 * `LiveFrame` を読み書きするのはこのファイルと登録の CLI だけ (`live-frames.boundary.test.ts` が見張る)。
 * 画像は非公開バケットから**ブラウザが直接取る** (Vercel の関数でも next/image でも中継しない)。`withClearance` で読めた admin / member にだけ期限つきの URL を付ける。
 */

import { withClearance, type TransactionClient } from "@/lib/db";
import { frameThumbKey, frameTitle, mergeIntoPrevious, splitFromSong, type FramePlace, type LiveFrameView } from "@/lib/live/frames";
import { framesInOutfitOrder, planOutfitLinks } from "@/lib/live/outfits";
import { jsonStringArray, maxReferencePhotos } from "@/lib/meetgreet/config";
import { isValidCrop } from "@/lib/meetgreet/crop";
import { signPlaybackUrl } from "@/lib/r2/videos";
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { logAudit } from "./audit";
import { LiveInputError, type ActingUser } from "./lives";

const FULL = { x: 0, y: 0, w: 1, h: 1 };
/** 番組の映像なので、見られるのは編集できる人だけ (viewer には有ることも見せない) */
const canSee = (user: ActingUser) => user.role === "admin" || user.role === "member";

const ORDER = [{ outfit: "asc" }, { sortOrder: "asc" }, { date: "asc" }, { atMs: "asc" }] as const;

/** ライブの画面・選ぶ画面に出すコマ (衣装の順) */
export async function listLiveFrames(user: ActingUser, liveId: string): Promise<LiveFrameView[]> {
  if (!canSee(user)) return [];
  const rows = await withClearance(user.clearance, (tx) => tx.liveFrame.findMany({ where: { liveId }, orderBy: [...ORDER] }));
  return Promise.all(
    rows.map(async (r) => {
      const [thumbUrl, fullUrl] = await Promise.all([signPlaybackUrl(frameThumbKey(r.cropKey)), signPlaybackUrl(r.fullKey)]);
      return {
        id: r.id,
        date: r.date,
        atMs: r.atMs,
        song: r.song,
        outfit: r.outfit,
        outfitId: r.outfitId,
        unsure: r.unsure,
        rejected: r.rejected,
        isRef: r.isRef,
        rect: isValidCrop(r.rect) ? r.rect : FULL,
        thumbUrl,
        fullUrl,
      };
    })
  );
}

/** スケッチの欄に出す分。`registered` が false (1 枚も登録が無い) なら入口を出さない */
export interface FrameRefs {
  registered: boolean;
  /** 選べるコマの数 (自信の無いものは除く) と、衣装の数 */
  total: number;
  outfits: number;
  /** 参照に入れたコマ */
  refs: { id: string; title: string; url: string | null; thumbUrl: string | null }[];
  /** 衣装ごと (`LiveOutfit` の id)。`cover` は、まだ絵が無い間に見せる 1 枚。`linked` は却下・自信なしも含むコマの数 */
  byOutfit: Record<string, { total: number; linked: number; refs: FrameRefs["refs"]; cover: string | null }>;
  /** まだ衣装に結び付いていないコマがある */
  loose: boolean;
}

/** 参照に入れたコマと、選べるコマの数 */
export async function listFrameRefs(user: ActingUser, liveId: string): Promise<FrameRefs> {
  if (!canSee(user)) return { registered: false, total: 0, outfits: 0, refs: [], byOutfit: {}, loose: false };
  const all = await withClearance(user.clearance, (tx) =>
    tx.liveFrame.findMany({
      where: { liveId },
      orderBy: [...ORDER],
      select: { id: true, date: true, atMs: true, song: true, outfit: true, outfitId: true, unsure: true, rejected: true, isRef: true, cropKey: true },
    })
  );
  const rows = all.filter((r) => !r.rejected);
  const refs = await Promise.all(
    rows.filter((r) => r.isRef).map(async (r) => {
      const [url, thumbUrl] = await Promise.all([signPlaybackUrl(r.cropKey), signPlaybackUrl(frameThumbKey(r.cropKey))]);
      return { outfitId: r.outfitId, ref: { id: r.id, title: frameTitle(r), url, thumbUrl } };
    })
  );
  const outfitIds = [...new Set(all.flatMap((r) => (r.outfitId ? [r.outfitId] : [])))];
  const byOutfit = await Promise.all(
    outfitIds.map(async (id) => {
      const own = rows.filter((r) => r.outfitId === id);
      const cover = own.find((r) => !r.unsure) ?? own[0];
      return [id, {
        total: own.filter((r) => !r.unsure).length,
        linked: all.filter((r) => r.outfitId === id).length,
        refs: refs.filter((r) => r.outfitId === id).map((r) => r.ref),
        cover: cover ? await signPlaybackUrl(frameThumbKey(cover.cropKey)) : null,
      }] as const;
    })
  );
  return {
    registered: all.length > 0,
    total: rows.filter((r) => !r.unsure).length,
    outfits: new Set(rows.map((r) => r.outfit)).size,
    refs: refs.map((r) => r.ref),
    byOutfit: Object.fromEntries(byOutfit),
    loose: all.some((r) => !r.outfitId && !r.rejected),
  };
}

/** 生成に使うコマの置き場所。**このライブの、参照に入れてあるものだけ**を返す */
export const findFrameRefKeys = (tx: TransactionClient, liveId: string, ids: string[]) => findRefKeys(tx, { liveId }, ids);

/** 同じく、**その衣装の、参照に入れてあるものだけ** (別の衣装のコマを混ぜて描かせない) */
export const findOutfitFrameKeys = (tx: TransactionClient, outfitId: string, ids: string[]) => findRefKeys(tx, { outfitId }, ids);

async function findRefKeys(tx: TransactionClient, where: { liveId: string } | { outfitId: string }, ids: string[]): Promise<{ id: string; key: string }[]> {
  if (ids.length === 0) return [];
  const rows = await tx.liveFrame.findMany({
    where: { ...where, id: { in: ids }, isRef: true, rejected: false },
    orderBy: [...ORDER],
    select: { id: true, cropKey: true },
  });
  return rows.map((r) => ({ id: r.id, key: r.cropKey }));
}

/** 参照に入れるコマを、渡した組み合わせに置き換える (空なら全部外す)。衣装を渡すと、その衣装のコマだけを置き換える */
export async function setFrameRefs(user: ActingUser, liveId: string, frameIds: string[], outfitId?: string): Promise<number> {
  const ids = [...new Set(frameIds)];
  const max = maxReferencePhotos(false);
  if (ids.length > max) throw new LiveInputError(`参照に入れられるのは ${max} 枚までです`);
  const scope = { liveId, ...(outfitId ? { outfitId } : {}) };
  await withClearance(user.clearance, async (tx) => {
    const found = await tx.liveFrame.count({ where: { ...scope, id: { in: ids }, rejected: false } });
    if (found !== ids.length) throw new LiveInputError("選んだコマが見つかりません。画面を読み込み直してください");
    await tx.liveFrame.updateMany({ where: { ...scope, isRef: true, id: { notIn: ids } }, data: { isRef: false } });
    await tx.liveFrame.updateMany({ where: { ...scope, isRef: false, id: { in: ids } }, data: { isRef: true } });
    await audit(tx, user, liveId, "refs", { count: ids.length, ...(outfitId ? { outfitId } : {}) });
  });
  return ids.length;
}

/** 参照から 1 枚外す (コマは候補に残る) */
export async function removeFrameRef(user: ActingUser, liveId: string, frameId: string): Promise<void> {
  await withClearance(user.clearance, async (tx) => {
    const { count } = await tx.liveFrame.updateMany({ where: { liveId, id: frameId }, data: { isRef: false } });
    if (count === 0) throw new LiveInputError("コマが見つかりません");
    await audit(tx, user, liveId, "ref.remove", { frameId });
  });
}

/** 「違う人・使えない」にする / 戻す。候補から下げるだけで、消さない */
export async function setFrameRejected(user: ActingUser, liveId: string, frameId: string, rejected: boolean): Promise<void> {
  await withClearance(user.clearance, async (tx) => {
    const { count } = await tx.liveFrame.updateMany({
      where: { liveId, id: frameId },
      data: rejected ? { rejected: true, isRef: false } : { rejected: false },
    });
    if (count === 0) throw new LiveInputError("コマが見つかりません");
    await audit(tx, user, liveId, rejected ? "reject" : "restore", { frameId });
  });
}

/** 「上とまとめる」 */
export function mergeOutfit(user: ActingUser, liveId: string, outfit: number): Promise<void> {
  return regroup(user, liveId, "merge", { outfit }, (rows) => mergeIntoPrevious(rows, outfit), "まとめる相手がありません");
}

/** 「この曲から別の衣装にする」 */
export function splitOutfit(user: ActingUser, liveId: string, frameId: string): Promise<void> {
  return regroup(user, liveId, "split", { frameId }, (rows) => splitFromSong(rows, frameId), "この衣装の最初の曲なので、分けられません");
}

async function regroup(
  user: ActingUser,
  liveId: string,
  action: string,
  metadata: Record<string, string | number>,
  plan: (rows: FramePlace[]) => { id: string; outfit: number }[] | null,
  refusal: string
): Promise<void> {
  await withClearance(user.clearance, async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Live" WHERE id = ${liveId} FOR UPDATE`;
    const rows = await tx.liveFrame.findMany({ where: { liveId }, select: { id: true, date: true, atMs: true, song: true, outfit: true, rejected: true } });
    const changes = plan(rows);
    if (!changes) throw new LiveInputError(refusal);
    // 行き先の番号ごとに 1 回で書く (コマの数だけ往復しない)
    for (const outfit of new Set(changes.map((c) => c.outfit))) {
      const ids = changes.filter((c) => c.outfit === outfit).map((c) => c.id);
      await tx.liveFrame.updateMany({ where: { liveId, id: { in: ids } }, data: { outfit } });
    }
    await attachFrames(tx, liveId, false);
    await audit(tx, user, liveId, action, metadata);
  });
}

const LINK = { id: true, date: true, atMs: true, song: true, outfit: true, outfitId: true, unsure: true, rejected: true } as const;

/**
 * コマの分け方に、絵と曲を持つ衣装 (`LiveOutfit`。docs/live-outfits.md) を追わせる。
 * `linkNew` は、まだどの衣装でもないコマを新しい衣装にするとき (衣装を 1 着も作っていないライブでは何も起きない)。
 * まとめて消える衣装の絵と曲は、寄せた先が引き継ぐ。曲の組が変わった衣装は「確かめた」を外す
 */
export async function attachFrames(tx: TransactionClient, liveId: string, linkNew: boolean) {
  const read = () => tx.liveFrame.findMany({ where: { liveId }, orderBy: [{ outfit: "asc" }, { date: "asc" }, { atMs: "asc" }], select: LINK });
  const [frames, outfits] = await Promise.all([read(), tx.liveOutfit.findMany({ where: { liveId }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] })]);
  // 全部「違う人」にした番号は、画面に出ていないので衣装にしない
  const shown = new Set(frames.filter((f) => !f.rejected).map((f) => f.outfit));
  const plan = planOutfitLinks(frames.filter((f) => f.outfitId !== null || shown.has(f.outfit)), outfits.map((o) => o.id), linkNew);
  const order = outfits.map((o) => o.id);

  for (const { from, into } of plan.absorb) {
    const a = outfits.find((o) => o.id === from)!;
    const b = await tx.liveOutfit.findUniqueOrThrow({ where: { id: into } });
    await tx.liveOutfitSong.updateMany({ where: { liveId, outfitId: from }, data: { outfitId: into } });
    await tx.liveOutfit.update({
      where: { id: into },
      data: {
        name: b.name || a.name,
        note: b.note || a.note,
        scene: b.scene || a.scene,
        extraSketchPrompt: b.extraSketchPrompt || a.extraSketchPrompt,
        sketchCandidates: [...jsonStringArray(a.sketchCandidates), ...jsonStringArray(b.sketchCandidates)],
        sketchKey: b.sketchKey ?? a.sketchKey,
        songsCheckedAt: null,
      },
    });
  }
  for (const { outfitId, frameIds } of plan.link) await tx.liveFrame.updateMany({ where: { liveId, id: { in: frameIds } }, data: { outfitId } });
  if (plan.absorb.length > 0) {
    const gone = plan.absorb.map((x) => x.from);
    await tx.liveOutfit.deleteMany({ where: { liveId, id: { in: gone } } });
    for (const id of gone) order.splice(order.indexOf(id), 1);
  }

  const created: string[] = [];
  let next = Math.max(-1, ...outfits.map((o) => o.sortOrder)) + 1;
  for (const { frameIds, after } of plan.create) {
    const { id } = await tx.liveOutfit.create({ data: { liveId, sortOrder: next++ }, select: { id: true } });
    await tx.liveFrame.updateMany({ where: { liveId, id: { in: frameIds } }, data: { outfitId: id } });
    created.push(id);
    order.splice(after ? order.indexOf(after) + 1 : order.length, 0, id);
    if (!after) continue;
    // 分けた先に映っている曲は、新しい衣装のほうへ移す
    const moved = frames.filter((f) => frameIds.includes(f.id));
    // 曲の行は曲マスタの表記になっていることがあるので、名寄せして比べる
    const key = (date: string, title: string) => `${date} ${normalizeSongTitle(title)}`;
    const shownIn = new Set(moved.map((f) => key(f.date, f.song)));
    const songs = await tx.liveOutfitSong.findMany({ where: { liveId, outfitId: after }, select: { id: true, date: true, title: true } });
    const ids = songs.filter((s) => shownIn.has(key(s.date, s.title))).map((s) => s.id);
    await tx.liveOutfitSong.updateMany({ where: { liveId, id: { in: ids } }, data: { outfitId: id } });
    await tx.liveOutfit.update({ where: { id: after }, data: { songsCheckedAt: null } });
  }
  if (plan.absorb.length > 0 || created.length > 0) await setOutfitOrder(tx, order);
  if (order.length > 0) await renumberFrames(tx, liveId);
  return { created, frames: await read() };
}

/** 着た順を、渡した並びに詰め直す */
export async function setOutfitOrder(tx: TransactionClient, ids: string[]): Promise<void> {
  await tx.$executeRaw`
    UPDATE "LiveOutfit" o SET "sortOrder" = v.i - 1, "updatedAt" = NOW()
    FROM unnest(${ids}::text[]) WITH ORDINALITY AS v(id, i) WHERE o.id = v.id`;
}

/** 選ぶ画面の「衣装 N」を、衣装の一覧の着た順に合わせる */
export async function renumberFrames(tx: TransactionClient, liveId: string): Promise<void> {
  const [frames, outfits] = await Promise.all([
    tx.liveFrame.findMany({ where: { liveId }, select: { id: true, outfit: true, outfitId: true } }),
    tx.liveOutfit.findMany({ where: { liveId }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }], select: { id: true } }),
  ]);
  for (const { outfit, frameIds } of framesInOutfitOrder(frames, outfits.map((o) => o.id))) {
    await tx.liveFrame.updateMany({ where: { liveId, id: { in: frameIds } }, data: { outfit } });
  }
}

function audit(tx: TransactionClient, user: ActingUser, liveId: string, action: string, metadata: Record<string, string | number>) {
  return logAudit({ actorId: user.id, action: `live.frame.${action}`, targetType: "Live", targetId: liveId, metadata }, tx);
}
