/**
 * ライブを曲ごとに見ながらのクリップの時刻 (docs/look-back-design.md「動画」)。DB を触らない。
 * 残すのは元の全編の動画の中の秒。画面では「曲名 1:23」(曲の頭から) で見せる
 */
import { parseTypedTime, rangeText, type MediaRange } from "@/lib/look-back/media-time";
import { formatTime } from "@/lib/video/watch";
import { PRE_ROLL_SEC, type LiveSongClipView } from "./song-clips";
import { clock } from "./watch";

type Song = Pick<LiveSongClipView, "title" | "videoAssetId" | "startSec" | "durationSec" | "headSec" | "endSec">;

/** 全編の中の、曲の頭 (秒) */
export const headOf = (s: Song) => Math.round(s.startSec + s.headSec);

/** その時刻に流れている曲。動画は前の曲の終わりに重なって切ってあるので、曲の中にあるものを先に選ぶ */
export function songAt<T extends { clip: Song | null }>(takes: T[], assetId: string, sec: number): (T & { clip: NonNullable<T["clip"]> }) | null {
  const files = takes.filter((t): t is T & { clip: NonNullable<T["clip"]> } => t.clip?.videoAssetId === assetId && sec >= t.clip.startSec && sec < t.clip.startSec + t.clip.durationSec);
  return files.find((t) => sec >= headOf(t.clip) && sec < t.clip.startSec + t.clip.endSec) ?? files[0] ?? null;
}

/** 押したときの、全編の中の秒。頭の少し前から流し始めるので、その間に押したら曲の頭にする */
export function pressedSec(song: Song, position: number): number {
  const early = song.headSec - position;
  return early > 0 && early <= PRE_ROLL_SEC + 0.5 ? headOf(song) : Math.floor(song.startSec + position);
}

/** 曲の頭から数えた時刻の読み書き。曲の前は「−0:12」 */
export function songClock(song: Song): { format: (sec: number) => string; parse: (text: string) => number | null } {
  const head = headOf(song);
  return {
    format: (sec) => clock(sec - head),
    parse: (text) => {
      const m = text.trim().match(/^([−\-－ー]?)\s*(.+)$/);
      const n = m && parseTypedTime(m[2]);
      if (n === null) return null;
      const sec = head + (m![1] ? -n : n);
      return sec >= 0 ? sec : null;
    },
  };
}

/** クリップの時刻と曲名。どの曲の動画にも無い所 (MC など) は、全編の中の時刻だけ */
export function momentOf(takes: { clip: Song | null }[], assetId: string, range: MediaRange): { time: string; song: string | null } {
  const song = range.start === null ? null : songAt(takes, assetId, range.start)?.clip;
  return song ? { time: rangeText(range, songClock(song).format), song: song.title } : { time: rangeText(range, formatTime), song: null };
}
