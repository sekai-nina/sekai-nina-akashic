"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import styles from "./look-back.module.css";

const PHONE = "(max-width: 767px)";
const subscribe = (l: () => void) => {
  const q = window.matchMedia(PHONE);
  q.addEventListener("change", l);
  return () => q.removeEventListener("change", l);
};
export const usePhone = () => useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches, () => false);

/** スマホの下の欄。iPhone はキーボードが出ても画面の高さが変わらず、下に固定したものが隠れる。見えている範囲の下端に合わせる */
export function useBottomSheet(ref: RefObject<HTMLElement | null>, phone: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!phone || !el) return;
    const view = window.visualViewport;
    const place = () => {
      const bottom = view ? view.offsetTop + view.height : window.innerHeight;
      el.style.transform = `translateY(${Math.round(bottom - el.offsetHeight)}px)`;
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(el);
    view?.addEventListener("resize", place);
    view?.addEventListener("scroll", place);
    return () => {
      watch.disconnect();
      view?.removeEventListener("resize", place);
      view?.removeEventListener("scroll", place);
      el.style.transform = "";
    };
  }, [ref, phone]);
}

/**
 * 選んだ所にメモを付けて残す欄。PC は選んだ所のそば、スマホは画面の下 (キーボードが出たらその上)。
 * 選んだ所には `data-hl="pick"` を付けておく
 */
export function ClipSheet({
  quote,
  box,
  picked,
  note,
  onNote,
  byTouch,
  button,
  hint,
  children,
  onClose,
  onSave,
}: {
  quote: string;
  /** 選んだ所を含む箱。PC の位置の基準 */
  box: RefObject<HTMLElement | null>;
  /** 選んだ所が変わったら、欄を置き直す */
  picked: unknown;
  /** 閉じても残るように、書きかけは親が持つ */
  note: string;
  onNote: (note: string) => void;
  byTouch: boolean;
  button: string;
  hint?: ReactNode;
  /** メモの上に足す欄 (動画と声の時刻) */
  children?: ReactNode;
  onClose: () => void;
  /** 残せなかったら理由を返す */
  onSave: () => Promise<string | null>;
}) {
  const phone = usePhone();
  const ref = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    // 指のときは勝手にキーボードを出さない (そのまま残すことも多く、本文が隠れる)
    if (!byTouch) input.current?.focus({ preventScroll: true });
  }, [byTouch, picked]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useBottomSheet(ref, phone);

  // PC: 選んだ所のすぐ下。入らなければ上。スマホ: 選んだ所が欄に隠れたら、その分だけ送る
  useLayoutEffect(() => {
    const el = ref.current;
    const base = box.current;
    const main = document.querySelector("main");
    const marks = base?.querySelectorAll('[data-hl="pick"]');
    if (!el || !base || !main || !marks?.length) return;
    const first = marks[0].getBoundingClientRect();
    const last = marks[marks.length - 1].getBoundingClientRect();
    if (phone) {
      const over = last.bottom - (el.getBoundingClientRect().top - 16);
      if (over > 0) main.scrollTop += over;
      return;
    }
    const b = base.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    const below = last.bottom + 10 + el.offsetHeight <= m.bottom;
    const above = first.top - 10 - el.offsetHeight >= m.top;
    el.style.left = `${Math.max(0, Math.min(first.left - b.left, b.width - el.offsetWidth))}px`;
    el.style.top = `${(below || !above ? last.bottom + 10 : first.top - 10 - el.offsetHeight) - b.top}px`;
  }, [phone, picked, box]);

  const save = () => {
    if (pending) return;
    setError(null);
    start(async () => {
      const failed = await onSave();
      if (failed) setError(failed);
    });
  };

  return (
    <form
      ref={ref}
      className={phone ? styles.sheet : styles.popover}
      aria-label="クリップ"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className={styles.formHead}>
        <p className={styles.quote}>{quote}</p>
        <button type="button" className={styles.close} aria-label="閉じる" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      {children}
      <div className={styles.formLine}>
        <input ref={input} className="input" aria-label="メモ" placeholder="メモ（なくてもよい）" value={note} enterKeyHint="done" onChange={(e) => onNote(e.target.value)} />
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "保存中…" : button}
        </button>
      </div>
      {hint && <p className={styles.formNote}>{hint}</p>}
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
    </form>
  );
}
