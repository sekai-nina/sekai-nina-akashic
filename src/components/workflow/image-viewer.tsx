"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";

export interface ViewerImage {
  id: string;
  url: string;
  title: string;
}

/**
 * スケッチの参照写真の拡大表示。前後の写真へ送れる (← → キー・ボタン・左右のスワイプ)。
 * スマホは 2 本指で拡大・縮小、拡大中は 1 本指で動かす。ダブルタップで 2.5 倍と元の大きさを切り替える。
 * 画像はブラウザが R2 から直接読む (Vercel の関数を通さない。`docs/performance.md`)
 */
export function ImageViewer({
  images,
  index,
  onIndex,
  onClose,
  picked,
  onToggle,
  status,
}: {
  images: ViewerImage[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** 参照に選んでいるか (渡すと「参照にする」ボタンを出す) */
  picked?: (id: string) => boolean;
  onToggle?: (id: string) => void;
  /** 選んだ枚数 (ボタンの左に出す) */
  status?: string;
}) {
  const img = images[index];
  const [scale, setScale] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const closeRef = useRef<HTMLButtonElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    startDist: number;
    startScale: number;
    start: { x: number; y: number };
    startPos: { x: number; y: number };
    moved: boolean;
  } | null>(null);
  const lastTap = useRef(0);

  const go = useCallback(
    (d: number) => {
      if (images.length < 2) return;
      onIndex((index + d + images.length) % images.length);
    },
    [images.length, index, onIndex]
  );

  // 写真が替わったら拡大を戻す
  useEffect(() => {
    setScale(1);
    setPos({ x: 0, y: 0 });
  }, [index]);

  // キー操作は最新の go / onClose を見る (開いている間、focus と背面のスクロール止めを張り直さない)
  const keys = useRef({ go, onClose });
  keys.current = { go, onClose };
  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") keys.current.onClose();
      else if (e.key === "ArrowLeft") keys.current.go(-1);
      else if (e.key === "ArrowRight") keys.current.go(1);
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  function dist() {
    const [a, b] = [...pointers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  function onPointerDown(e: React.PointerEvent) {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gesture.current = {
      startDist: dist(),
      startScale: scale,
      start: { x: e.clientX, y: e.clientY },
      startPos: pos,
      moved: false,
    };
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (pointers.current.size >= 2 && g.startDist > 0) {
      g.moved = true;
      setScale(Math.min(5, Math.max(1, (g.startScale * dist()) / g.startDist)));
      return;
    }
    const dx = e.clientX - g.start.x;
    const dy = e.clientY - g.start.y;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true;
    if (scale > 1) setPos({ x: g.startPos.x + dx, y: g.startPos.y + dy });
  }

  function onPointerUp(e: React.PointerEvent) {
    const g = gesture.current;
    const wasPinch = pointers.current.size >= 2;
    pointers.current.delete(e.pointerId);
    if (!g || wasPinch) {
      // 2 本指の片方を離した: 残りの指から測り直す
      if (pointers.current.size === 1) {
        const [p] = [...pointers.current.values()];
        gesture.current = { startDist: 0, startScale: scale, start: p, startPos: pos, moved: true };
      }
      if (scale <= 1) setPos({ x: 0, y: 0 });
      return;
    }
    gesture.current = null;
    const dx = e.clientX - g.start.x;
    const dy = e.clientY - g.start.y;
    // 拡大していなければ、左右のスワイプで前後の写真へ
    if (scale <= 1 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      go(dx < 0 ? 1 : -1);
      return;
    }
    if (!g.moved) {
      const now = Date.now();
      if (now - lastTap.current < 300) {
        lastTap.current = 0;
        if (scale > 1) {
          setScale(1);
          setPos({ x: 0, y: 0 });
        } else setScale(2.5);
      } else lastTap.current = now;
    }
  }

  function onWheel(e: React.WheelEvent) {
    const next = Math.min(5, Math.max(1, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    setScale(next);
    if (next <= 1) setPos({ x: 0, y: 0 });
  }

  if (!img) return null;
  const on = picked?.(img.id) ?? false;

  return (
    <div role="dialog" aria-modal="true" aria-label="写真の拡大" className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white">
      <div className="flex shrink-0 items-center gap-2 px-3 py-2 text-xs">
        <span className="tabular-nums text-white/70">
          {index + 1} / {images.length}
        </span>
        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-white/80">{img.title}</span>
        {status && <span role="status" className="shrink-0 tabular-nums">{status}</span>}
        {onToggle && (
          <button
            type="button"
            onClick={() => onToggle(img.id)}
            aria-pressed={on}
            className={
              "inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 " +
              (on ? "bg-blue-600 font-semibold text-white" : "border border-white/40 text-white hover:bg-white/10")
            }
          >
            {on && <Check size={15} strokeWidth={4} aria-hidden />}
            {on ? "参照に選択中" : "参照に選ぶ"}
          </button>
        )}
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="閉じる"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-slate-800 hover:bg-white"
        >
          <X size={16} aria-hidden />
        </button>
      </div>
      <div
        className="relative flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={img.id}
          src={img.url}
          alt={img.title}
          draggable={false}
          className="max-h-full max-w-full object-contain"
          style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})`, transition: gesture.current ? "none" : "transform 120ms" }}
        />
        {images.length > 1 && (
          <>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => go(-1)}
              aria-label="前の写真"
              className="absolute left-2 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 hover:bg-black/70"
            >
              <ChevronLeft size={22} aria-hidden />
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => go(1)}
              aria-label="次の写真"
              className="absolute right-2 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 hover:bg-black/70"
            >
              <ChevronRight size={22} aria-hidden />
            </button>
          </>
        )}
      </div>
      <p className="shrink-0 px-3 pb-3 pt-1 text-center text-[0.72rem] text-white/60">
        左右にスワイプ・← → で前後の写真。2 本指・ダブルタップ・ホイールで拡大
      </p>
    </div>
  );
}
