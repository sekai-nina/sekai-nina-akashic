"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { placeMemo, type Box } from "./clip-memo-place";

/** 通り過ぎただけでは出さない・色とメモのすき間を通っても消さないための間 */
const OPEN_MS = 120;
const CLOSE_MS = 180;

/** 吹き出しに出すもの。クリップのメモか、その言葉をもう引用している記事 */
export type Memo =
  | { kind: "clip"; note: string }
  | { kind: "quoted"; shortId: string; title: string; draft: boolean };

/** 吹き出しのある印 (`RichTextContent` が付ける)。値は `memos` の id を空白でつないだもの */
const MARK = "mark[data-memos]";
const markOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>(MARK) : null);
const selecting = () => !(window.getSelection()?.isCollapsed ?? true);
/** キーボードで色にいる間。止まったままのカーソルの下が変わっても、開け閉めしない */
const byKeyboard = (box: HTMLElement | null) =>
  !!(markOf(document.activeElement) ?? (box?.contains(document.activeElement) ? document.activeElement : null))?.matches(":focus-visible");

/** 開いているメモ。折り返した色は 1 行ごとに箱が分かれるので、どの行に出すかも持つ */
interface Open { mark: HTMLElement; line: number }

/** 点に当たる行。無ければ (キーボードなど) 最初の行 */
function lineAt(mark: HTMLElement, x: number, y: number): number {
  const i = [...mark.getClientRects()].findIndex((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 4 && y <= r.bottom + 4);
  return Math.max(0, i);
}

/**
 * 本文のクリップ済みの色にはそのメモを、記事に引用済みの下線には記事の題とリンクを出す。
 * マウスは乗せると、指は触れると、キーボードは Tab で印に移ると出る。Esc・外を触る・範囲選択で閉じる。
 * 吹き出しは DOM では本文の後ろにあるので、キーボードでは印の上の Enter で中のリンクへ移る (Esc で印に戻る)。
 * 本文の外に `fixed` で重ねるので、文字は動かず、範囲選択の位置 (`locateSelection`) にも関わらない
 */
export function ClipMemo({ containerRef, memos }: { containerRef: RefObject<HTMLElement | null>; memos: Map<string, Memo> }) {
  const [open, setOpen] = useState<Open | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const boxId = useId();

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let timer = 0;
    let frame = 0;
    // Safari の click には pointerType が無いので、押した時点で控える
    let pressedBy = "";
    // Safari はリンクを押してもフォーカスを移さない (relatedTarget が無い)。押した時点で控えないと、開く前に消える
    let pressedInBox = false;
    const later = (ms: number, act: () => void) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(act, ms);
    };
    const close = () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      setOpen(null);
    };
    const show = (mark: HTMLElement, line: number) => {
      window.clearTimeout(timer);
      setOpen((now) => (now?.mark === mark && now.line === line ? now : { mark, line }));
    };
    const inBox = (target: EventTarget | null) => target instanceof Node && !!boxRef.current?.contains(target);

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch" || byKeyboard(boxRef.current)) return;
      if (inBox(e.target)) return window.clearTimeout(timer);
      const mark = markOf(e.target);
      if (!mark || !container.contains(mark)) return later(CLOSE_MS, close);
      if (e.buttons || selecting()) return;
      later(OPEN_MS, () => !selecting() && mark.isConnected && show(mark, lineAt(mark, e.clientX, e.clientY)));
    };
    // 押し始めたら閉じる (選択のじゃまをしない)。指で色を触ったときの開け閉めは click で決める
    const onDown = (e: PointerEvent) => {
      pressedBy = e.pointerType;
      pressedInBox = inBox(e.target);
      const mark = markOf(e.target);
      if (inBox(e.target) || (e.pointerType === "touch" && mark && container.contains(mark))) return;
      close();
    };
    const onClick = (e: MouseEvent) => {
      if (pressedBy !== "touch") return;
      const mark = markOf(e.target);
      if (!mark || selecting()) return close();
      const line = lineAt(mark, e.clientX, e.clientY);
      // 直前に別の所へ触れた分の「少ししたら閉じる」を取り消す (残すと、開いた直後に閉じる)
      window.clearTimeout(timer);
      setOpen((now) => (now?.mark === mark ? null : { mark, line }));
    };
    const onFocus = (e: FocusEvent) => {
      const mark = markOf(e.target);
      if (!mark?.matches(":focus-visible")) return;
      // 画面の外の色へ移ったときは、ブラウザーがそこまで送り終えてから位置を決める
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => document.activeElement === mark && show(mark, 0));
    };
    const onBlur = (e: FocusEvent) => markOf(e.target) && !pressedInBox && !inBox(e.relatedTarget) && close();
    const onKey = (e: KeyboardEvent) => {
      pressedInBox = false;
      const mark = markOf(document.activeElement);
      if (e.key === "Escape") {
        // 中のリンクにいたら、読んでいた印に戻す
        if (inBox(document.activeElement)) container.querySelector<HTMLElement>(`${MARK}[aria-describedby="${boxId}"]`)?.focus();
        close();
      } else if (e.key === "Enter" && mark && container.contains(mark)) {
        const link = boxRef.current?.querySelector("a");
        if (!link) return;
        e.preventDefault();
        link.focus();
      }
    };
    // メモの文を選んでコピーするのは止めない
    const onSelect = () => selecting() && !inBox(window.getSelection()!.anchorNode) && close();

    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerdown", onDown, true);
    container.addEventListener("click", onClick);
    container.addEventListener("focusin", onFocus);
    container.addEventListener("focusout", onBlur);
    document.addEventListener("keydown", onKey);
    document.addEventListener("selectionchange", onSelect);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerdown", onDown, true);
      container.removeEventListener("click", onClick);
      container.removeEventListener("focusin", onFocus);
      container.removeEventListener("focusout", onBlur);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("selectionchange", onSelect);
    };
  }, [containerRef, boxId]);

  // 重なった所は、かかっている記事とメモを全部出す
  const shown = open ? (open.mark.dataset.memos ?? "").split(" ").flatMap((id) => { const memo = memos.get(id); return memo ? [{ id, memo }] : []; }) : [];
  const key = shown.map((x) => x.id).join(" ");
  const hasLink = shown.some((x) => x.memo.kind === "quoted");

  useLayoutEffect(() => {
    if (!open || !key) return setPlace(null);
    const { mark, line } = open;
    // 描き直しで色が別の要素に替わった
    if (!mark.isConnected) return setOpen(null);
    const follow = () => {
      const box = boxRef.current;
      const rects = mark.getClientRects();
      const at = rects[Math.min(line, rects.length - 1)];
      // 描き直しでクリップが消えた・スクロールで画面の外に出た
      const main = mark.closest("main")?.getBoundingClientRect();
      const view: Box = { left: main?.left ?? 0, right: main?.right ?? window.innerWidth, top: main?.top ?? 0, bottom: main?.bottom ?? window.innerHeight };
      if (!box || !at || at.bottom < view.top || at.top > view.bottom) return setOpen(null);
      setPlace(placeMemo(at, { width: box.offsetWidth, height: box.offsetHeight }, view));
    };
    follow();
    mark.setAttribute("aria-describedby", boxId);
    window.addEventListener("scroll", follow, { passive: true, capture: true });
    window.addEventListener("resize", follow);
    return () => {
      mark.removeAttribute("aria-describedby");
      window.removeEventListener("scroll", follow, { capture: true });
      window.removeEventListener("resize", follow);
    };
  }, [open, key, memos, boxId]);

  if (!key) return null;
  return (
    <div
      ref={boxRef}
      id={boxId}
      // リンクを含むときは tooltip にできない (tooltip の中は操作できないものとして読み上げられる)
      role={hasLink ? "dialog" : "tooltip"}
      aria-label={hasLink ? "引用済みの記事とメモ" : undefined}
      onBlur={(e) => {
        const to = e.relatedTarget;
        if (to instanceof Node && !e.currentTarget.contains(to) && to !== open?.mark) setOpen(null);
      }}
      // 位置が決まるまでは見せない (左上に一瞬出るのを防ぐ)
      style={{ left: place?.left ?? 0, top: place?.top ?? 0, visibility: place ? "visible" : "hidden" }}
      className="fixed z-40 max-h-60 w-max max-w-[min(20rem,calc(100vw-1rem))] space-y-2 overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm leading-relaxed text-slate-800 shadow-lg"
    >
      {shown.map(({ id, memo }) => (
        <p key={id} className="whitespace-pre-wrap [overflow-wrap:anywhere] [&+&]:border-t [&+&]:border-slate-200 [&+&]:pt-2">
          {memo.kind === "clip" ? (
            <>
              {/* 引用済みの記事と並ぶときだけ、どちらの話かを添える */}
              {hasLink && <span className="mr-1.5 text-[0.72rem] text-slate-500">クリップのメモ</span>}
              {memo.note}
            </>
          ) : (
            <>
              <span className="text-purple-700">記事に引用済み: </span>
              <Link href={`/articles/${memo.shortId}`} className="font-medium text-indigo-700 underline underline-offset-2 max-md:inline-block max-md:py-3">
                {memo.title}
              </Link>
              {memo.draft && <span className="ml-1.5 text-[0.72rem] text-amber-700">下書き</span>}
            </>
          )}
        </p>
      ))}
    </div>
  );
}
