/**
 * ライブの一覧と曲の行に出す、小さい絵 (docs/live-thumbs.md)。**`/lives` の画面だけのもの。**
 *
 * 映像から切り出した絵はアセットにしないので、ギャラリー・記事の出典・公開サイト・公開 API・MCP には出ない。
 * `LiveThumb` を読み書きするのはこのファイルと登録の CLI だけ (`live-thumbs.boundary.test.ts` が見張る)。
 * 絵は非公開バケットから**ブラウザが直接取る** (Vercel の関数でも next/image でも中継しない)。`withClearance` で読めた admin / member にだけ期限つきの URL を付ける。
 */
import type { Prisma } from "@prisma/client";
import { withClearance } from "@/lib/db";
import type { LiveThumbView } from "@/lib/live/thumbs";
import { signPlaybackUrl } from "@/lib/r2/videos";
import { logAudit } from "./audit";
import { LiveInputError, type ActingUser } from "./lives";

/** 番組の映像なので、見られるのは編集できる人だけ (viewer には有ることも見せない)。曲ごとの動画 (`LiveSongClip`) と同じ */
const canSee = (user: ActingUser) => user.role === "admin" || user.role === "member";

/** 先頭が、一覧に出す 1 枚: 人が選んだもの、無ければよく写っている順 */
const ORDER = [{ chosenAt: { sort: "desc", nulls: "last" } }, { sortOrder: "asc" }, { id: "asc" }] satisfies Prisma.LiveThumbOrderByWithRelationInput[];
// 写真のアセットは、閲覧者に見えなければ RLS で null になる
const SELECT = { id: true, liveId: true, songClipId: true, caption: true, key: true, focusY: true, chosenAt: true, asset: { select: { thumbnailUrl: true } } } satisfies Prisma.LiveThumbSelect;

async function view(r: Prisma.LiveThumbGetPayload<{ select: typeof SELECT }>): Promise<LiveThumbView[]> {
  const url = r.key ? await signPlaybackUrl(r.key) : (r.asset?.thumbnailUrl ?? null);
  return url ? [{ id: r.id, songClipId: r.songClipId, caption: r.caption, url, focusY: r.focusY, fromVideo: r.key !== null, chosen: r.chosenAt !== null }] : [];
}

/** ライブごとの、一覧に出す 1 枚 (`Live.id` → 絵)。絵の無いライブは入らない。見えない写真は、1 枚に絞る前に外す */
export async function listLiveCovers(user: ActingUser): Promise<Record<string, LiveThumbView>> {
  if (!canSee(user)) return {};
  // Prisma の distinct は全部の行を読んでから間引くので、DB で 1 枚に絞る。並びは ORDER と同じ
  const rows = await withClearance(user.clearance, async (tx) => {
    const ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT ON (t."liveId") t.id FROM "LiveThumb" t LEFT JOIN "Asset" a ON a.id = t."assetId"
      WHERE t.key IS NOT NULL OR a."thumbnailUrl" IS NOT NULL
      ORDER BY t."liveId", t."chosenAt" DESC NULLS LAST, t."sortOrder", t.id`;
    return tx.liveThumb.findMany({ where: { id: { in: ids.map((r) => r.id) } }, select: SELECT });
  });
  const covers = await Promise.all(rows.map(async (r) => (await view(r)).map((v) => [r.liveId, v] as const)));
  return Object.fromEntries(covers.flat());
}

/** 1 本のライブの絵。先頭が一覧に出ているもの */
export async function listLiveThumbs(user: ActingUser, liveId: string): Promise<LiveThumbView[]> {
  if (!canSee(user)) return [];
  const rows = await withClearance(user.clearance, (tx) => tx.liveThumb.findMany({ where: { liveId }, orderBy: ORDER, select: SELECT }));
  return (await Promise.all(rows.map(view))).flat();
}

/** 一覧に出す 1 枚を選ぶ。`null` なら、自動で決まる 1 枚に戻す。絵は消さない */
export async function chooseLiveThumb(user: ActingUser, liveId: string, thumbId: string | null): Promise<void> {
  if (!canSee(user)) throw new LiveInputError("替えられるのは編集できる人だけです");
  await withClearance(user.clearance, async (tx) => {
    // 同時に押しても、選んだものが 2 つにならないように
    const live = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Live" WHERE id = ${liveId} FOR UPDATE`;
    if (live.length === 0) throw new LiveInputError("ライブが見つかりません");
    const before = await tx.liveThumb.findFirst({ where: { liveId, chosenAt: { not: null } }, select: { id: true } });
    if (thumbId && !(await tx.liveThumb.findFirst({ where: { id: thumbId, liveId }, select: { id: true } }))) throw new LiveInputError("絵が見つかりません。画面を読み込み直してください");
    await tx.liveThumb.updateMany({ where: { liveId, chosenAt: { not: null } }, data: { chosenAt: null } });
    if (thumbId) await tx.liveThumb.updateMany({ where: { liveId, id: thumbId }, data: { chosenAt: new Date() } });
    await logAudit({ actorId: user.id, action: "live.thumb.choose", targetType: "Live", targetId: liveId, metadata: { before: before?.id ?? null, after: thumbId } }, tx);
  });
}
