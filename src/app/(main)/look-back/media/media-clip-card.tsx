"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { X } from "lucide-react";
import type { MediaRange } from "@/lib/look-back/media-time";
import { useBottomSheet, usePhone } from "../clip-sheet";
import sheet from "../look-back.module.css";
import styles from "./media.module.css";
import { readDraft, TimeFields, type Clock, type TimeDraft } from "./times";

/**
 * 動画を見ながらクリップする欄。PC は題の下、スマホは画面の下 (キーボードが出たらその上)。
 * 再生には触らない (止めない・戻さない)。続きを見ながら書ける
 */
export function MediaClipCard({
  draft,
  onDraft: setDraft,
  focusTime,
  note,
  onNote,
  clock,
  now,
  hint,
  byTouch,
  button,
  onClose,
  onSave,
  onRemove,
}: {
  /** 閉じても・置き場所が替わっても残るように、書きかけは親が持つ。欄を開き直すときは `key` を替える */
  draft: TimeDraft;
  onDraft: (draft: TimeDraft) => void;
  /** 時刻から書き始める */
  focusTime: boolean;
  note: string;
  onNote: (note: string) => void;
  clock: Clock;
  /** 今の時刻。分からない動画 (Drive) では渡さない */
  now?: () => number | null;
  hint?: string;
  byTouch: boolean;
  button: string;
  onClose: () => void;
  /** 残せなかったら理由を返す */
  onSave: (range: MediaRange, note: string) => Promise<string | null>;
  onRemove?: () => Promise<string | null>;
}) {
  const phone = usePhone();
  const ref = useRef<HTMLFormElement>(null);
  const time = useRef<HTMLInputElement>(null);
  const memo = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useBottomSheet(ref, phone);

  useEffect(() => {
    // 指のときは勝手にキーボードを出さない (映像に出ている時刻が隠れる)
    if (!byTouch) (focusTime ? time : memo).current?.focus({ preventScroll: true });
    // 開いたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const run = (act: () => Promise<string | null>) => {
    if (pending) return;
    setError(null);
    start(async () => setError(await act()));
  };
  const save = () =>
    run(async () => {
      const range = readDraft(draft, clock);
      if (typeof range === "string") return range;
      if (range.start === null && range.end === null && !note.trim()) return "時刻かメモのどちらかを入れてください";
      return onSave(range, note.trim());
    });

  return (
    <form
      ref={ref}
      className={phone ? sheet.sheet : styles.card}
      aria-label="クリップ"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className={styles.cardHead}>
        <TimeFields draft={draft} onChange={setDraft} clock={clock} now={now} first={time} />
        <button type="button" className={sheet.close} aria-label="閉じる" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      {hint && <p className={sheet.formNote}>{hint}</p>}
      <div className={sheet.formLine}>
        <input ref={memo} className="input" aria-label="メモ" placeholder="メモ（なくてもよい）" value={note} enterKeyHint="done" onChange={(e) => onNote(e.target.value)} />
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "保存中…" : button}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {onRemove && (
        <button type="button" className="section-link tap" disabled={pending} onClick={() => run(onRemove)}>
          このクリップを消す
        </button>
      )}
    </form>
  );
}
