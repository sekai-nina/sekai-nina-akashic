/** 動画・音声のクリップの時刻 (docs/look-back-design.md)。DB を触らない */
import { formatTime, parseTime } from "@/lib/video/watch";

/** 24 時間を超える素材は無い */
const MAX_SEC = 24 * 3600;

/** スマホの数字だけのキーボードには「:」が無い。「1234」は 12:34、「10234」は 1:02:34、2 桁までは秒と読む */
export function parseTypedTime(text: string): number | null {
  const t = text.normalize("NFKC").trim();
  const sec = /^\d{3,6}$/.test(t) ? parseTime(t.replace(/^(\d*?)(\d{1,2})(\d{2})$/, (_, h: string, m: string, s: string) => [h, m, s].filter(Boolean).join(":"))) : parseTime(t);
  return sec !== null && sec <= MAX_SEC ? sec : null;
}

export interface MediaRange { start: number | null; end: number | null }

/** 「8:40」「8:40〜9:10」 */
export const rangeText = ({ start, end }: MediaRange, format: (sec: number) => string = formatTime): string =>
  start === null ? "" : end === null ? format(start) : `${format(start)}〜${format(end)}`;

/** 残せない時刻なら理由。長さが分からないものは、長さでは断らない */
export function rangeProblem({ start, end }: MediaRange, durationSec: number | null): string | null {
  if (start === null) return end === null ? null : "始まりの時刻を入れてください";
  if (![start, end].every((s) => s === null || (Number.isInteger(s) && s >= 0 && s <= MAX_SEC))) return "時刻は 12:34 のように入れてください";
  if (end !== null && end <= start) return "終わりの時刻は、始まりより後にしてください";
  // 記録してある長さは、実際と 1〜2 秒ずれることがある
  if (durationSec && Math.max(start, end ?? 0) > durationSec + 5) return `この動画の長さ（${formatTime(durationSec)}）を超えています`;
  return null;
}

/** 動画・音声に付いたクリップ 1 つ */
export interface MediaClipView extends MediaRange {
  id: string;
  note: string;
  /** 字幕・文字起こしから選んだ言葉 */
  text: string;
  /** 付けた日時 */
  at: string;
  /** まだ「クリップ」にあり、その場で直せる。企画に移したものは企画の側で直す */
  editable: boolean;
}

/** 時刻の順。時刻の無いものは最後に、付けた順 */
export const byTime = (a: MediaClipView, b: MediaClipView) => (a.start ?? Infinity) - (b.start ?? Infinity) || a.at.localeCompare(b.at) || (a.id < b.id ? -1 : 1);
