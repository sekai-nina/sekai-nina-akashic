"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { clearReturn, markReturn, readSpot, returningTo, saveSpot, type ScrollSpot } from "@/lib/scroll-memory";

/** 目印にする要素。一覧の 1 件はほぼリンクなので、そのまま使う。リンクでない件には data-scroll-key を付ける */
const ITEM = "[data-scroll-key], a[href]";
/** 画像の高さで後から動くのを直し続ける時間 */
const SETTLE_MS = 1500;
/** 中身が届くのを待つ上限 */
const WAIT_MS = 10_000;
/** 目印の件がもう無いとき、px で合わせるまで待つ時間 */
const MISSING_MS = 1000;
const IDLE_MS = 120;

const here = () => location.pathname + location.search;
const keyOf = (el: Element) => el.getAttribute("data-scroll-key") ?? `href:${el.getAttribute("href")}`;
const selectorOf = (key: string) => (key.startsWith("href:") ? `a[href="${CSS.escape(key.slice(5))}"]` : `[data-scroll-key="${CSS.escape(key)}"]`);

function spotOf(main: HTMLElement, el: Element | null): ScrollSpot {
  const top = main.scrollTop;
  if (!el) return { top };
  const key = keyOf(el);
  const index = [...main.querySelectorAll(selectorOf(key))].indexOf(el);
  return { top, anchor: { key, index, offset: el.getBoundingClientRect().top - main.getBoundingClientRect().top } };
}

/** 拡大表示などが一覧を覆っている。目印を探せないので、覆う前の控えを残す */
function covered(main: HTMLElement): boolean {
  const r = main.getBoundingClientRect();
  return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[role=dialog]");
}

/** 貼り付いて動かない帯・重なって出ている物・中で別にスクロールする枠の中。`<main>` を動かしても高さが合わず、目印にならない */
function pinned(el: Element, main: HTMLElement): boolean {
  for (let e: Element | null = el; e && e !== main; e = e.parentElement) {
    const { position, overflowY } = getComputedStyle(e);
    if (position === "sticky" || position === "fixed") return true;
    if ((overflowY === "auto" || overflowY === "scroll") && e.scrollHeight > e.clientHeight) return true;
  }
  return false;
}

/** いま見えている一番上の件。一覧が長くても重くならないよう、点で探す */
function firstVisible(main: HTMLElement): Element | null {
  const r = main.getBoundingClientRect();
  for (let y = r.top + 48; y < r.bottom - 48; y += 48) {
    // 真ん中が格子のすき間に当たる幅があるので、少しずらした所も見る
    for (const x of [r.left + r.width / 2, r.left + r.width / 2 + 60, r.left + 40]) {
      const el = document.elementFromPoint(x, y)?.closest(ITEM);
      if (el && main.contains(el) && !pinned(el, main)) return el;
    }
  }
  return null;
}

/**
 * 一覧から 1 件を開いて戻ったとき、見ていた位置に戻す。戻る・進む・スワイプ (`src/instrumentation-client.ts`) と、
 * 上の「戻る」・本文の「← 〇〇へ」 (`markReturn`) のときだけ。新しく開いたときは何もしない (Next が一番上から出す)
 */
export function ScrollKeeper() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  /** いま画面に出ている URL */
  const shown = useRef<string | null>(null);
  const restoring = useRef<(() => void) | null>(null);

  useEffect(() => {
    const main = document.querySelector("main");
    if (!main) return;
    let idle = 0;
    const remember = (el: Element | null) => {
      if (!restoring.current && shown.current) saveSpot(shown.current, spotOf(main, el));
    };
    const onScroll = () => {
      window.clearTimeout(idle);
      idle = window.setTimeout(() => shown.current === here() && !covered(main) && remember(firstVisible(main)), IDLE_MS);
    };
    const onClick = (e: MouseEvent) => {
      const item = (e.target as Element | null)?.closest?.(ITEM);
      if (!item || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (main.contains(item) && !item.closest("[role=dialog]")) {
        restoring.current?.();
        remember(pinned(item, main) ? firstVisible(main) : item);
      }
      const a = item.closest("a[href]");
      if (!a) return; // その場で拡大するだけの件
      // 本文の「← 〇〇へ」も「戻る」。見ていた一覧なら、その位置に戻す
      if (a.hasAttribute("data-page-back")) markReturn(a.getAttribute("href")!);
      else clearReturn();
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("click", onClick, true);
    return () => {
      window.clearTimeout(idle);
      restoring.current?.();
      main.removeEventListener("scroll", onScroll);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  useLayoutEffect(() => {
    const url = here();
    const first = shown.current === null;
    if (shown.current === url && restoring.current) return;
    shown.current = url;
    restoring.current?.();
    // よそのページから、ブラウザの戻るで読み込み直したとき
    if (first && (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "back_forward") markReturn(url);
    if (returningTo() !== url) {
      clearReturn();
      return;
    }
    const main = document.querySelector("main");
    if (main) restoring.current = restore(main, readSpot(url), () => (restoring.current = null));
  }, [pathname, search]);

  return null;
}

/** 目印の件が元の高さに来るまで合わせ続ける。人が触ったらすぐやめる。戻り値で止める */
function restore(main: HTMLElement, spot: ScrollSpot | null, done: () => void): (() => void) | null {
  if (!spot) {
    main.scrollTop = 0;
    return null;
  }
  const started = performance.now();
  let settledAt = 0;
  let frame = 0;
  /** 画面の外では仮の高さに縮む入れ物 (ギャラリーの月)。縮んだままだと位置を測れないので、合わせる間だけ実寸で描く */
  let box: HTMLElement | null | undefined;
  const touch = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  const stop = () => {
    cancelAnimationFrame(frame);
    if (box) box.style.contentVisibility = "";
    for (const t of touch) window.removeEventListener(t, stop);
    done();
  };
  const step = () => {
    const now = performance.now();
    const { anchor } = spot;
    const found = anchor && main.querySelectorAll(selectorOf(anchor.key));
    const el = found && (found[anchor.index] ?? found[0]);
    if (el) {
      if (box === undefined) {
        box = el.parentElement;
        while (box && getComputedStyle(box).contentVisibility !== "auto") box = box.parentElement;
        if (box) box.style.contentVisibility = "visible";
      }
      const delta = el.getBoundingClientRect().top - main.getBoundingClientRect().top - anchor.offset;
      if (Math.abs(delta) > 1) main.scrollTop += delta;
      settledAt ||= now;
    } else if ((!anchor || now - started > MISSING_MS) && !main.querySelector(".animate-pulse") && main.scrollHeight - main.clientHeight >= spot.top) {
      // 目印が無い (その件が消えた)。届く高さのときだけ合わせる。届かないのに下まで送ると、続きの読み込みが走り続ける
      main.scrollTop = spot.top;
      settledAt ||= now;
    }
    if (settledAt ? now - settledAt > SETTLE_MS : now - started > WAIT_MS) return stop();
    frame = requestAnimationFrame(step);
  };
  for (const t of touch) window.addEventListener(t, stop, { passive: true });
  step();
  return stop;
}
