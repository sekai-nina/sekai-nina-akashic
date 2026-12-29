/**
 * ライブ映像の衣装のコマ (docs/live-frames.md)。**スケッチの参照専用。**
 *
 * アセットにも企画の素材にもしないので、ギャラリー・関連メディア・記事の出典・公開サイト・公開 API には出ない。
 * `LiveFrame` を読み書きするのはこのファイルと登録の CLI だけ (`live-frames.boundary.test.ts` が見張る)。
 * 画像は非公開バケットから**ブラウザが直接取る** (Vercel の関数でも next/image でも中継しない)。`withClearance` で読めた admin / member にだけ期限つきの URL を付ける。
 */

import { withClearance, type TransactionClient } from "@/lib/db";
import { frameThumbKey, frameTitle, mergeIntoPrevious, splitFromSong, type FramePlace, type LiveFrameView } from "@/lib/live/frames";
import { maxReferencePhotos } from "@/lib/meetgreet/config";
import { isValidCrop } from "@/lib/meetgreet/crop";
import { signPlaybackUrl } from "@/lib/r2/videos";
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

/** スケッチの欄に出す分: 参照に入れたコマと、選べるコマの数。`registered` が false (1 枚も登録が無い) なら入口を出さない */
export async function listFrameRefs(
  user: ActingUser,
  liveId: string
): Promise<{ registered: boolean; total: number; outfits: number; refs: { id: string; title: string; url: string | null; thumbUrl: string | null }[] }> {
  if (!canSee(user)) return { registered: false, total: 0, outfits: 0, refs: [] };
  const all = await withClearance(user.clearance, (tx) =>
    tx.liveFrame.findMany({
      where: { liveId },
      orderBy: [...ORDER],
      select: { id: true, date: true, atMs: true, song: true, outfit: true, unsure: true, rejected: true, isRef: true, cropKey: true },
    })
  );
  const rows = all.filter((r) => !r.rejected);
  return {
    registered: all.length > 0,
    total: rows.filter((r) => !r.unsure).length,
    outfits: new Set(rows.map((r) => r.outfit)).size,
    refs: await Promise.all(
      rows.filter((r) => r.isRef).map(async (r) => {
        const [url, thumbUrl] = await Promise.all([signPlaybackUrl(r.cropKey), signPlaybackUrl(frameThumbKey(r.cropKey))]);
        return { id: r.id, title: frameTitle(r), url, thumbUrl };
      })
    ),
  };
}

/** 生成に使うコマの置き場所。**このライブの、参照に入れてあるものだけ**を返す */
export async function findFrameRefKeys(tx: TransactionClient, liveId: string, ids: string[]): Promise<{ id: string; key: string }[]> {
  if (ids.length === 0) return [];
  const rows = await tx.liveFrame.findMany({
    where: { id: { in: ids }, liveId, isRef: true, rejected: false },
    orderBy: [...ORDER],
    select: { id: true, cropKey: true },
  });
  return rows.map((r) => ({ id: r.id, key: r.cropKey }));
}

/** 参照に入れるコマを、渡した組み合わせに置き換える (空なら全部外す) */
export async function setFrameRefs(user: ActingUser, liveId: string, frameIds: string[]): Promise<number> {
  const ids = [...new Set(frameIds)];
  const max = maxReferencePhotos(false);
  if (ids.length > max) throw new LiveInputError(`参照に入れられるのは ${max} 枚までです`);
  await withClearance(user.clearance, async (tx) => {
    const found = await tx.liveFrame.count({ where: { liveId, id: { in: ids }, rejected: false } });
    if (found !== ids.length) throw new LiveInputError("選んだコマが見つかりません。画面を読み込み直してください");
    await tx.liveFrame.updateMany({ where: { liveId, isRef: true, id: { notIn: ids } }, data: { isRef: false } });
    await tx.liveFrame.updateMany({ where: { liveId, isRef: false, id: { in: ids } }, data: { isRef: true } });
    await audit(tx, user, liveId, "refs", { count: ids.length });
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
    const rows = await tx.liveFrame.findMany({ where: { liveId }, select: { id: true, date: true, atMs: true, song: true, outfit: true, rejected: true } });
    const changes = plan(rows);
    if (!changes) throw new LiveInputError(refusal);
    // 行き先の番号ごとに 1 回で書く (コマの数だけ往復しない)
    for (const outfit of new Set(changes.map((c) => c.outfit))) {
      const ids = changes.filter((c) => c.outfit === outfit).map((c) => c.id);
      await tx.liveFrame.updateMany({ where: { liveId, id: { in: ids } }, data: { outfit } });
    }
    await audit(tx, user, liveId, action, metadata);
  });
}

function audit(tx: TransactionClient, user: ActingUser, liveId: string, action: string, metadata: Record<string, string | number>) {
  return logAudit({ actorId: user.id, action: `live.frame.${action}`, targetType: "Live", targetId: liveId, metadata }, tx);
}
