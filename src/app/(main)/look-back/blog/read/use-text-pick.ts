"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { locateSelection } from "@/lib/text-selection";
import type { Pick, TextLine } from "./blog-text";

/** 指で範囲を選び終わったとみなすまで */
const SELECT_MS = 600;

/** `BlogText` の中の言葉を選ぶ。`content` が無い・`enabled` でない間は選べない */
export function useTextPick(box: RefObject<HTMLElement | null>, content: string | undefined, enabled: boolean) {
  const [pick, setPick] = useState<Pick | null>(null);
  /** 指の選択がまだ生きている。色を付けると本文の要素が作り直され、選択の端がずれるので、消えるまで付けない */
  const [selecting, setSelecting] = useState(false);
  const pointer = useRef("mouse");
  useEffect(() => {
    if (!enabled || content === undefined) return;
    const take = () => {
      const sel = window.getSelection();
      const el = box.current?.querySelector<HTMLElement>("[data-text-content]");
      if (!sel || sel.isCollapsed || !sel.rangeCount || !el) return;
      const got = locateSelection(sel.getRangeAt(0), el, content);
      if (!got) return;
      setPick({ start: got.start, end: got.end });
      // マウスは、選んだ色をこちらで付け直す。指の選択は、つまみで直せるように残す
      if (pointer.current === "mouse") sel.removeAllRanges();
      else setSelecting(true);
    };
    let timer = 0;
    const onDown = (e: PointerEvent) => {
      pointer.current = e.pointerType;
    };
    const onUp = () => pointer.current === "mouse" && window.setTimeout(take, 0);
    const onSelect = () => {
      window.clearTimeout(timer);
      if (window.getSelection()?.isCollapsed ?? true) setSelecting(false);
      else if (pointer.current !== "mouse") timer = window.setTimeout(take, SELECT_MS);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("selectionchange", onSelect);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("selectionchange", onSelect);
    };
  }, [box, enabled, content]);

  /** 指で行を押すと、その行を選ぶ。ほかの行を押すと、そこまで広がる */
  const tapLine = useCallback((line: TextLine) => {
    if (pointer.current === "mouse" || !(window.getSelection()?.isCollapsed ?? true)) return;
    setPick((p) => {
      if (!p) return line;
      if (p.start === line.start && p.end === line.end) return null;
      if (line.start >= p.start && line.end <= p.end) return line;
      return { start: Math.min(p.start, line.start), end: Math.max(p.end, line.end) };
    });
  }, []);
  return { pick, setPick, selecting, tapLine, pointer };
}
