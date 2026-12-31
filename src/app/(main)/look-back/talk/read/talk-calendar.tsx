import { calendarCells, mdwLabel, talkCount, WEEKDAYS, type TalkDayRow } from "@/lib/look-back/talks";
import own from "../talk.module.css";

/** その月の日。色つきは読んだ日、押すとその日へ動く。いまの並びに無い日は押せない */
export function TalkCalendar({ ym, rows, days, today, onPick }: { ym: string; rows: ReadonlyMap<string, TalkDayRow>; days: ReadonlySet<string>; today: string; onPick: (day: string) => void }) {
  return (
    <>
      <div className={own.calendar}>
        {WEEKDAYS.map((w) => (
          <b key={w}>{w}</b>
        ))}
        {calendarCells(ym).map((day, i) => {
          if (!day) return <span key={i} />;
          const r = rows.get(day);
          const n = r ? talkCount(r) : 0;
          return (
            <button
              key={day}
              type="button"
              disabled={!days.has(day)}
              data-read={r?.readAt ? "" : undefined}
              aria-current={day === today ? "true" : undefined}
              aria-label={`${mdwLabel(day)}　${n}件${r?.readAt ? "　読んだ" : ""}`}
              onClick={() => onPick(day)}
            >
              {Number(day.slice(8))}
              <small>{n || "　"}</small>
            </button>
          );
        })}
      </div>
      <p className={own.legend}>色つきは読んだ日。数字は、文・写真・動画・声の数</p>
    </>
  );
}
