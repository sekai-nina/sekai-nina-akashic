/**
 * 動画の印 (docs/look-back-design.md「動画」): 見た・続きの時刻は本人だけ、クリップの数と「クリップし切った」は共有。
 * ライブは、1 曲ずつの動画ではなく、元の全編の動画 1 本 (= 1 公演) に付ける
 */
import { withSession } from "@/lib/db";
import type { MediaClipView } from "@/lib/look-back/media-time";
import { NO_VIDEO_MARK, type VideoMark } from "@/lib/watch/marks";
import { versionsOf } from "@/lib/watch/video";
import { doneKey, readDoneOf } from "./clip-viewpoints";
import { listMediaClips } from "./clips";
import { videoMaterials } from "./material-clip-progress";
import { readMarks } from "./reading-marks";

interface Actor { id: string; clearance: string }

export interface VideoMarks {
  marks: Record<string, VideoMark>;
  /** 動画ごとのクリップ。無いものは入れない */
  clips: Record<string, MediaClipView[]>;
}

interface Marked { id: string; same?: string[]; others?: Marked[] }

/** `same` は、同じ動画なので並べなかった素材。そちらに付いたクリップも数える。`others` は 1 本ずつ別に返す */
export async function listVideoMarks(user: Actor, rows: Marked[]): Promise<VideoMarks> {
  const videos = rows.flatMap(versionsOf);
  const ids = videos.map((v) => v.id);
  if (ids.length === 0) return { marks: {}, clips: {} };
  const [found, { read, done }] = await Promise.all([
    listMediaClips(user, videos.flatMap((v) => [v.id, ...(v.same ?? [])])),
    withSession(user, async (tx) => {
      const read = await readMarks(tx, user.id, "video", ids);
      const materials = await videoMaterials(tx, ids);
      const byKey = await readDoneOf(tx, [...materials.values()]);
      return { read, done: new Map([...materials].map(([id, m]) => [id, byKey.get(doneKey(m.sourceKey, m.itemKey))])) };
    }),
  ]);
  const clips: VideoMarks["clips"] = {};
  const marks: VideoMarks["marks"] = {};
  for (const v of videos) {
    const own = [v.id, ...(v.same ?? [])].flatMap((id) => found.get(id) ?? []);
    if (own.length > 0) clips[v.id] = own;
    const r = read.get(v.id);
    marks[v.id] = {
      ...NO_VIDEO_MARK,
      clips: own.length,
      clippedAt: own.map((c) => c.at).sort()[0] ?? null,
      done: done.get(v.id) ?? {},
      ...(r && { readAt: r.readAt, position: r.position, seenAt: r.seenAt }),
    };
  }
  return { marks, clips };
}
