/**
 * 場面の分析 (`VideoSceneTask.result.scenes`) から、ギャラリーに並べる切り抜きを取り出す。純粋関数。
 *
 * 切り抜きの mp4 (`videoFileId`) があるのは 3 分を超える動画の場面だけ (短い動画は場面が動画全体で、スクショしか作らない)。
 * 表紙は場面のスクショ (`posterFileId`。最大 2048px) ではなく、同じスクショの縮小 (`thumb-<slot>`。640px) を使う。
 * docs/video-scenes-design.md「ギャラリーで切り抜きを見せる」
 */

export interface SceneFileRef {
  id: string;
  slot: string;
  playbackKey: string | null;
}

export interface SceneClip {
  sceneId: string;
  startSec: number;
  endSec: number;
  clip: SceneFileRef;
  /** 表紙の縮小画像。縮小が無ければスクショそのもの、スクショも無ければ null */
  poster: SceneFileRef | null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/** 場面の順 (開始の早い順) に、mp4 のファイルが見つかった場面だけを返す */
export function sceneClips(result: unknown, files: SceneFileRef[]): SceneClip[] {
  const scenes = (result as { scenes?: unknown } | null)?.scenes;
  if (!Array.isArray(scenes)) return [];
  const byId = new Map(files.map((f) => [f.id, f]));
  const bySlot = new Map(files.map((f) => [f.slot, f]));
  const clips: SceneClip[] = [];
  for (const raw of scenes) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    const clipId = str(s.videoFileId);
    const startSec = num(s.start);
    const endSec = num(s.end);
    if (!clipId || startSec === null || endSec === null || endSec <= startSec) continue;
    const clip = byId.get(clipId);
    if (!clip) continue;
    const posterId = str(s.posterFileId);
    const shot = posterId ? byId.get(posterId) : undefined;
    const poster = shot ? (bySlot.get(`thumb-${shot.slot}`) ?? shot) : null;
    clips.push({ sceneId: str(s.id) ?? clipId, startSec, endSec, clip, poster });
  }
  return clips.sort((a, b) => a.startSec - b.startSec);
}

/**
 * R2 に置く key。Drive のファイルごとに 1 つ。
 * 分析し直すとワーカーは同じ slot (C0001・S0001…) の行を使い回し、中身だけ別の Drive ファイルに差し替える。
 * 行の id だけの key だと、写すときに古い切り抜きが「置き済み」として使われ続けるので、Drive のファイル ID も入れる。
 */
export function sceneCopyKey(file: { id: string; mimeType: string; storageKey?: string | null }): string {
  const drive = file.storageKey?.replace(/[^A-Za-z0-9_-]/g, "");
  return `scenes/${file.id}${drive ? `-${drive}` : ""}.${file.mimeType === "video/mp4" ? "mp4" : "jpg"}`;
}

/** 「1:02:03」「4:05」 */
export function formatSceneTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
