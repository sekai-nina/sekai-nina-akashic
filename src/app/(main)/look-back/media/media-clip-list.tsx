import { Pencil } from "lucide-react";
import type { MediaClipView } from "@/lib/look-back/media-time";
import sheet from "../look-back.module.css";
import styles from "./media.module.css";

/** 残したクリップ。押すとその時刻へ戻る */
export function MediaClipList({ clips, time: timeOf, place, canEdit, onSeek, onEdit, empty }: { clips: MediaClipView[]; time: (clip: MediaClipView) => string; /** 時刻の横に出す場所 (ライブの曲名)。null ならそこへは移れない */ place?: (clip: MediaClipView) => string | null; canEdit: boolean; onSeek: (sec: number) => void; onEdit: (clip: MediaClipView) => void; empty: string }) {
  if (clips.length === 0) return <p className="meta py-3">{empty}</p>;
  return (
    <ul>
      {clips.map((c) => {
        const time = timeOf(c);
        const at = place?.(c);
        const inner = (
          <>
            {time && <b className={styles.clipTime}>{time}</b>}
            <span className="min-w-0">
              {at && <span className="meta block">{at}</span>}
              <span className={sheet.clipNote}>{c.note || (c.text ? "" : <span className="meta font-normal">（メモなし）</span>)}</span>
              {c.text && <span className={sheet.clipText}>{c.text}</span>}
            </span>
          </>
        );
        return (
          <li key={c.id} className={styles.clipRow}>
            {c.start === null || at === null ? (
              <div className={styles.clip}>{inner}</div>
            ) : (
              <button type="button" className={styles.clip} title="この時刻から見る" onClick={() => onSeek(c.start!)}>
                {inner}
              </button>
            )}
            {canEdit && c.editable ? (
              <button type="button" className={styles.edit} aria-label={`${time || "時刻なし"}のクリップを直す`} onClick={() => onEdit(c)}>
                <Pencil size={16} aria-hidden />
              </button>
            ) : (
              !c.editable && <span className={styles.moved}>企画に入れた</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
