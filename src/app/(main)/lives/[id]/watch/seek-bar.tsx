"use client";

import { useEffect, useState, type RefObject } from "react";
import { LEAD_IN_SEC, PRE_ROLL_SEC } from "@/lib/live/song-clips";
import { clock } from "@/lib/live/watch";
import css from "./live-watch.module.css";

/**
 * 再生の位置。数えるのは曲の頭からで、曲の前から見ているときだけ「−0:12」になる。
 * `wide` は、頭と終わりを直している間。ファイルの端から端まで動かせる。
 * 1 秒に 4 回動くので、画面全体ではなくここだけを描き直す
 */
export function SeekBar({ video, from, head, end, wide, onSeek }: { video: RefObject<HTMLVideoElement | null>; from: number; head: number; end: number; wide?: { until: number }; onSeek: (sec: number) => void }) {
  const [sec, setSec] = useState(from);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    // 替えた直後の 0 秒を拾わない (移る前の知らせ)
    const on = () => v.readyState >= 2 && !v.seeking && setSec(v.currentTime);
    v.addEventListener("timeupdate", on);
    return () => v.removeEventListener("timeupdate", on);
  }, [video]);

  const min = wide || (from < head - PRE_ROLL_SEC - 1 && head >= LEAD_IN_SEC) ? -head : 0;
  const max = (wide?.until ?? end) - head;
  const at = Math.min(Math.max(min, sec - head), max);
  return (
    <div className="flex items-center gap-2.5 text-xs tabular-nums text-slate-500">
      <span className="min-w-9">{clock(at)}</span>
      <input
        type="range"
        className={css.range}
        min={min}
        max={max}
        step={0.1}
        value={at}
        aria-label="再生の位置"
        aria-valuetext={clock(at)}
        onChange={(e) => {
          setSec(head + Number(e.target.value));
          onSeek(head + Number(e.target.value));
        }}
      />
      <span>{clock(max)}</span>
    </div>
  );
}
