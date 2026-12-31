"use client";

import { type RefObject } from "react";
import { parseTypedTime, type MediaRange } from "@/lib/look-back/media-time";
import { formatTime } from "@/lib/video/watch";
import styles from "./media.module.css";

/** 時刻の見せ方と読み方。ライブは、元の動画の秒を曲の頭からの時刻で見せる */
export interface Clock {
  format: (sec: number) => string;
  parse: (text: string) => number | null;
}
export const PLAIN: Clock = { format: formatTime, parse: parseTypedTime };

/** 書いている途中の時刻。読めない字も、直せるようにそのまま持つ */
export interface TimeDraft { start: string; end: string; withEnd: boolean }

export const draftOf = ({ start, end }: MediaRange, clock: Clock): TimeDraft => ({
  start: start === null ? "" : clock.format(start),
  end: end === null ? "" : clock.format(end),
  withEnd: end !== null,
});

/** 読めないものがあれば、その理由 */
export function readDraft(d: TimeDraft, clock: Clock): MediaRange | string {
  const read = (text: string) => (text.trim() === "" ? null : clock.parse(text));
  const [start, end] = [read(d.start), d.withEnd ? read(d.end) : null];
  if ((start === null && d.start.trim() !== "") || (d.withEnd && end === null && d.end.trim() !== "")) return "時刻は 12:34 のように入れてください";
  return { start, end };
}

const STEP = 5;

/** 始まりと、付けたいときだけ終わり。`now` は、今の時刻が分かる動画だけ */
export function TimeFields({ draft, onChange, clock, now, first }: { draft: TimeDraft; onChange: (d: TimeDraft) => void; clock: Clock; now?: () => number | null; first?: RefObject<HTMLInputElement | null> }) {
  const field = (key: "start" | "end", label: string) => {
    const sec = clock.parse(draft[key]);
    const put = (to: number | null) => to !== null && onChange({ ...draft, [key]: clock.format(to) });
    return (
      <div className={styles.time}>
        <span className={styles.timeName}>{label}</span>
        <input
          ref={key === "start" ? first : undefined}
          className={`input ${styles.timeInput}`}
          aria-label={`${label}の時刻`}
          inputMode="numeric"
          autoComplete="off"
          placeholder="1234"
          value={draft[key]}
          onChange={(e) => onChange({ ...draft, [key]: e.target.value })}
          onBlur={() => put(sec)}
        />
        {sec === null && now ? (
          <button type="button" className="btn-secondary" onClick={() => put(now())}>
            今の時刻
          </button>
        ) : (
          [-STEP, STEP].map((d) => (
            <button key={d} type="button" className="btn-secondary" disabled={sec === null} aria-label={`${label}を ${STEP} 秒${d < 0 ? "前" : "後"}へ`} onClick={() => put(Math.max(0, sec! + d))}>
              {d < 0 ? "−" : "+"}{STEP}秒
            </button>
          ))
        )}
      </div>
    );
  };
  return (
    <div className={styles.times}>
      {field("start", "始まり")}
      {draft.withEnd ? (
        field("end", "終わり")
      ) : (
        <button type="button" className={`section-link tap ${styles.addEnd}`} onClick={() => onChange({ ...draft, withEnd: true })}>
          終わりも付ける
        </button>
      )}
    </div>
  );
}
