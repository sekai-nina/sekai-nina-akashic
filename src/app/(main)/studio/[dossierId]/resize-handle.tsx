"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * 作業台の領域の境目 (PC)。ドラッグで隣の欄の幅を変え、この端末 (localStorage) に覚える。
 * 幅は `.studio` に CSS 変数 (`--studio-left` など) で載せ、グリッドの列がそれを読む。ダブルクリックで既定に戻す
 *
 * - `from="left"`: 親 (グリッド) の左端から境目までを幅にする (素材の欄)
 * - `from="right"`: 境目から親の右端までを幅にする (右の欄)
 */
export function ResizeHandle({
  cssVar,
  storageKey,
  from,
  min,
  keep,
  label,
  className,
}: {
  cssVar: string;
  storageKey: string;
  from: "left" | "right";
  /** この欄の最小の幅 (px) */
  min: number;
  /** 反対側に残す最小の幅 (px) */
  keep: number;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  const root = () => ref.current?.closest<HTMLElement>(".studio") ?? null;

  // 覚えた幅を戻す (キーが変わったら — 見返す間の幅 ⇔ ふだんの幅 — その幅に)
  useEffect(() => {
    const el = root();
    if (!el) return;
    const saved = Number(readStored(storageKey));
    if (saved > 0) el.style.setProperty(cssVar, `${saved}px`);
    else el.style.removeProperty(cssVar);
  }, [cssVar, storageKey]);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const grid = ref.current?.parentElement;
    const el = root();
    if (!grid || !el || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const rect = grid.getBoundingClientRect();
    let width = 0;
    const move = (ev: PointerEvent) => {
      const raw = from === "left" ? ev.clientX - rect.left : rect.right - ev.clientX;
      width = Math.round(Math.max(min, Math.min(raw, rect.width - keep)));
      el.style.setProperty(cssVar, `${width}px`);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      document.body.style.removeProperty("user-select");
      document.body.style.removeProperty("cursor");
      if (width > 0) writeStored(storageKey, String(width));
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  }

  function reset() {
    root()?.style.removeProperty(cssVar);
    writeStored(storageKey, null);
  }

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={`${label}（ドラッグで幅を変える・ダブルクリックで元に戻す）`}
      onPointerDown={onPointerDown}
      onDoubleClick={reset}
      className={cn("group relative cursor-col-resize touch-none select-none self-stretch", className)}
    >
      <div className="sticky top-0 flex h-[calc(100dvh-3rem-var(--site-header))] max-h-full items-center justify-center">
        <div className="h-full w-px bg-slate-200 transition-colors group-hover:w-1 group-hover:rounded group-hover:bg-indigo-400 group-active:w-1 group-active:bg-indigo-500" />
      </div>
    </div>
  );
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 覚えられないだけ
  }
}
