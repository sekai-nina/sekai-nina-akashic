/**
 * 1 曲ずつに切ったライブの動画 (docs/live-songs.md)。**ログインした人が `/lives/[id]/watch` で見るためだけのもの。**
 *
 * アセットにも企画の素材にもしないので、ギャラリー・関連メディア・記事の出典・公開サイト・公開 API・MCP には出ない。
 * `LiveSongClip` を読み書きするのはこのファイルと登録の CLI だけ (`live-song-clips.boundary.test.ts` が見張る)。
 * 動画は非公開バケットから**ブラウザが直接取る** (Vercel の関数で中継しない)。`withClearance` で読めた admin / member にだけ期限つきの URL を付ける。
 */
import { withClearance } from "@/lib/db";
import { rangeProblem, songClipFileName, type LiveSongClipView } from "@/lib/live/song-clips";
import { headPlaybackObject, signDownloadUrl, signPlaybackUrl } from "@/lib/r2/videos";
import { logAudit } from "./audit";
import { LiveInputError, type ActingUser } from "./lives";

/** 配信の録画なので、見られるのは編集できる人だけ (viewer には有ることも見せない)。衣装のコマ (`LiveFrame`) と同じ */
const canSee = (user: ActingUser) => user.role === "admin" || user.role === "member";

/** 1 本のライブの、曲ごとの動画 (公演・曲順)。URL は手元の計算で付くだけで、動画は取りに行かない */
export async function listSongClips(user: ActingUser, liveId: string): Promise<LiveSongClipView[]> {
  if (!canSee(user)) return [];
  const rows = await withClearance(user.clearance, (tx) =>
    tx.liveSongClip.findMany({
      where: { liveId },
      orderBy: [{ date: "asc" }, { label: "asc" }, { position: "asc" }],
      include: { song: { select: { title: true } } },
    })
  );
  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      date: r.date,
      label: r.label,
      position: r.position,
      // 曲マスタの表記を直したら、セトリと同じ表記になる
      title: r.song?.title ?? r.title,
      videoAssetId: r.videoAssetId,
      startSec: r.startMs / 1000,
      durationSec: r.durationMs / 1000,
      headSec: r.headMs / 1000,
      endSec: r.endMs / 1000,
      needsCheck: r.unsure && r.checkedAt === null,
      url: await signPlaybackUrl(r.key),
      sizeBytes: r.sizeBytes,
    }))
  );
}

/** 一覧と曲名の検索に出す、動画のある曲 (URL は付けない) */
export async function listSongClipPlaces(user: ActingUser): Promise<{ liveId: string; date: string; label: string; position: number; title: string; videoAssetId: string | null }[]> {
  if (!canSee(user)) return [];
  const rows = await withClearance(user.clearance, (tx) =>
    tx.liveSongClip.findMany({ select: { liveId: true, date: true, label: true, position: true, title: true, videoAssetId: true, song: { select: { title: true } } } })
  );
  return rows.map(({ song, ...r }) => ({ ...r, title: song?.title ?? r.title }));
}

/** 映像のある公演 (全編の動画 1 本ずつ)。古い順。件数を数えるだけの所で使う (動画の URL は返さない) */
export async function listRecordings(clearance: string): Promise<{ id: string; liveId: string }[]> {
  const rows = await withClearance(clearance, (tx) =>
    tx.liveSongClip.findMany({ where: { videoAssetId: { not: null } }, distinct: ["videoAssetId"], orderBy: [{ date: "asc" }, { label: "asc" }], select: { videoAssetId: true, liveId: true } })
  );
  return rows.map((r) => ({ id: r.videoAssetId!, liveId: r.liveId }));
}

/** 元の全編の動画 → どのライブのどの公演か */
export async function liveOfRecording(user: ActingUser, assetId: string): Promise<{ id: string; name: string; date: string; label: string } | null> {
  if (!canSee(user)) return null;
  const row = await withClearance(user.clearance, (tx) =>
    tx.liveSongClip.findFirst({ where: { videoAssetId: assetId }, select: { date: true, label: true, live: { select: { id: true, name: true } } } })
  );
  return row && { ...row.live, date: row.date, label: row.label };
}

/** 端末に保存するための期限つきの URL。押したときに 1 曲ずつ作る。動画は R2 からブラウザが直接取る */
export async function songClipDownloadUrl(user: ActingUser, clipId: string): Promise<{ url: string; fileName: string }> {
  if (!canSee(user)) throw new LiveInputError("保存できるのは編集できる人だけです");
  const clip = await withClearance(user.clearance, (tx) =>
    tx.liveSongClip.findUnique({ where: { id: clipId }, include: { song: { select: { title: true } }, live: { select: { name: true } } } })
  );
  // 無い動画の URL を開くと、画面が R2 のエラーに替わってしまうので、先に確かめる
  const fileName = clip ? songClipFileName({ ...clip, live: clip.live.name, title: clip.song?.title ?? clip.title }) : "";
  const url = clip && (await headPlaybackObject(clip.key)) ? await signDownloadUrl(clip.key, fileName) : null;
  if (!url) throw new LiveInputError("動画が見つかりません。画面を読み込み直してください");
  return { url, fileName };
}

/** 画面で直した頭と終わりを保存し、「要確認」を消す。変わるのは時刻だけで、動画は切り直さない。返すのはライブの id */
export async function saveSongClipRange(user: ActingUser, clipId: string, range: { headMs: number; endMs: number }): Promise<string> {
  if (!canSee(user)) throw new LiveInputError("直せるのは編集できる人だけです");
  return withClearance(user.clearance, async (tx) => {
    const clip = await tx.liveSongClip.findUnique({ where: { id: clipId }, select: { liveId: true, durationMs: true, headMs: true, endMs: true } });
    if (!clip) throw new LiveInputError("動画が見つかりません。画面を読み込み直してください");
    const problem = rangeProblem(range, clip.durationMs);
    if (problem) throw new LiveInputError(problem);
    await tx.liveSongClip.update({ where: { id: clipId }, data: { headMs: range.headMs, endMs: range.endMs, checkedAt: new Date() } });
    await logAudit(
      { actorId: user.id, action: "live.songClip.range", targetType: "Live", targetId: clip.liveId, metadata: { clipId, before: { headMs: clip.headMs, endMs: clip.endMs }, after: range } },
      tx
    );
    return clip.liveId;
  });
}
