"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import mark from "@/components/viewpoint/viewpoint.module.css";
import { formatTime } from "@/lib/video/watch";
import styles from "./media.module.css";
import { PLAIN } from "./times";

/**
 * 「見た」のボタン (本人だけ)。終わりまで再生すると自動で付く動画でも、手で付け外しできる。
 * `position` を渡すと (今の時刻が分からない Drive の動画)、止めた時刻を手で残せる
 */
export function SeenToggle({ seen, position, durationSec, label = "見た", onSeen, onPosition }: { seen: boolean; position?: number | null; durationSec?: number | null; label?: string; onSeen: (seen: boolean) => void; onPosition?: (sec: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const keep = () => {
    const sec = text!.trim() === "" ? 0 : PLAIN.parse(text!);
    if (sec === null) return setError("時刻は 12:34 のように入れてください");
    if (durationSec && sec > durationSec) return setError(`この動画の長さ（${formatTime(durationSec)}）を超えています`);
    onPosition!(sec);
    setText(null);
    setError(null);
  };
  return (
    <div className={styles.seen}>
      <button type="button" className={mark.toggle} aria-pressed={seen} onClick={() => onSeen(!seen)}>
        <span className={mark.check} aria-hidden>
          <Check size={15} strokeWidth={3} />
        </span>
        <span>{label}</span>
      </button>
      {position != null &&
        onPosition &&
        (text === null ? (
          <button type="button" className="section-link tap" onClick={() => setText(position > 0 ? formatTime(position) : "")}>
            {position > 0 ? `${formatTime(position)} まで見た（直す）` : "途中で止めた時刻を残す"}
          </button>
        ) : (
          <form
            className={styles.time}
            aria-label="止めた時刻"
            onSubmit={(e) => {
              e.preventDefault();
              keep();
            }}
          >
            <input className={`input ${styles.timeInput}`} aria-label="止めた時刻" inputMode="numeric" autoComplete="off" autoFocus placeholder="1234" value={text} onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="btn-secondary">
              残す
            </button>
            <button type="button" className="section-link tap" onClick={() => { setText(null); setError(null); }}>
              やめる
            </button>
          </form>
        ))}
      {error && (
        <p role="alert" className="w-full text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
