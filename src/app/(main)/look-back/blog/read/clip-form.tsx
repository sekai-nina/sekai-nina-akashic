"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition, type RefObject } from "react";
import { X } from "lucide-react";
import type { BlogBody } from "@/lib/domain/look-back-blogs";
import { write } from "@/lib/look-back/write";
import { stripImagePlaceholders } from "@/lib/utils";
import styles from "../../look-back.module.css";
import type { Pick } from "./blog-text";

const PHONE = "(max-width: 767px)";
const subscribe = (l: () => void) => {
  const q = window.matchMedia(PHONE);
  q.addEventListener("change", l);
  return () => q.removeEventListener("change", l);
};
const usePhone = () => useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches, () => false);

/** 選んだ言葉にメモを付けて残す。PC は言葉のそば、スマホは画面の下 (キーボードが出たらその上) */
export function ClipForm({
  body,
  pick,
  box,
  note,
  onNote,
  byTouch,
  onClose,
  onSaved,
  onFailed,
}: {
  body: BlogBody;
  pick: Pick;
  /** 本文の箱。PC の位置の基準 */
  box: RefObject<HTMLElement | null>;
  /** 閉じても残るように、書きかけは親が持つ */
  note: string;
  onNote: (note: string) => void;
  byTouch: boolean;
  onClose: () => void;
  onSaved: (clip: { id: string; start: number; end: number; note: string; text: string }) => void;
  /** もう別のブログに移っていて、この欄に理由を出せないときのため */
  onFailed: () => void;
}) {
  const phone = usePhone();
  const ref = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const text = stripImagePlaceholders(body.content.slice(pick.start, pick.end)).trim();
  const quotedIn = [...new Set(body.quoted.filter((r) => r.start < pick.end && r.end > pick.start).map((r) => r.article.title))];

  useEffect(() => {
    // 指のときは勝手にキーボードを出さない (そのまま残すことも多く、本文が隠れる)
    if (!byTouch) input.current?.focus({ preventScroll: true });
  }, [byTouch, pick]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // スマホ: iPhone はキーボードが出ても画面の高さが変わらず、下に固定したものが隠れる。見えている範囲の下端に合わせる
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
  }, [phone]);

  // PC: 選んだ言葉のすぐ下。入らなければ上。スマホ: 選んだ言葉が欄に隠れたら、その分だけ送る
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
  }, [phone, pick, box]);

  const save = () => {
    if (pending) return;
    setError(null);
    start(async () => {
      const r = await write({
        kind: "clip",
        assetId: body.id,
        note,
        excerpt: text,
        excerptType: body.textType,
        excerptStart: pick.start,
        excerptEnd: pick.end,
      });
      if (!r.ok) {
        onFailed();
        return setError(r.error);
      }
      onSaved({ id: r.id!, start: r.located ? pick.start : -1, end: r.located ? pick.end : -1, note: note.trim(), text });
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
        <p className={styles.quote}>{text}</p>
        <button type="button" className={styles.close} aria-label="閉じる" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      <div className={styles.formLine}>
        <input ref={input} className="input" aria-label="メモ" placeholder="メモ（なくてもよい）" value={note} enterKeyHint="done" onChange={(e) => onNote(e.target.value)} />
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "保存中…" : "クリップ"}
        </button>
      </div>
      {quotedIn.length > 0 && <p className={styles.formNote}>この言葉は、もう記事に引用しています（{quotedIn.join("、")}）</p>}
      {phone && byTouch && quotedIn.length === 0 && <p className={styles.formNote}>ほかの行を押すと、そこまで広がります</p>}
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
    </form>
  );
}
