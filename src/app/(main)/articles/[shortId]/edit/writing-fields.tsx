"use client";

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import type { FormatKind, MarkdownEditorHandle } from "./markdown-editor";

/** 白紙から書く画面 (`/studio/new` とコラムの作業台) の部品 */

export const WRITING_PLACEHOLDER = "ここから書く";

/** 記事の種類。変えても本文はそのまま */
export function WritingKind({
  name,
  value,
  onChange,
  options,
  disabled,
}: {
  name?: string;
  value: string;
  onChange: (value: string) => void;
  options: { key: string; label: string }[];
  disabled?: boolean;
}) {
  return (
    <select
      name={name}
      aria-label="記事の種類"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      className="h-11 max-w-full rounded-lg border border-slate-300 bg-white px-3 text-base! font-semibold disabled:opacity-60"
    >
      {!options.some((o) => o.key === value) && <option value={value}>(未設定)</option>}
      {options.map((o) => (
        <option key={o.key} value={o.key}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** 題名。長ければ折り返して伸びる。改行は入らず、Enter で本文へ移る */
export function WritingTitle({
  name,
  value,
  onChange,
  onEnter,
  disabled,
  ref: outer,
}: {
  name?: string;
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  disabled?: boolean;
  ref?: RefObject<HTMLTextAreaElement | null>;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = outer ?? own;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    // 幅が変わると折り返しが変わる
    let width = el.clientWidth;
    const seen = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      requestAnimationFrame(fit);
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [ref, value]);
  return (
    <textarea
      ref={ref}
      name={name}
      aria-label="題名"
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, " "))}
      onKeyDown={(e) => {
        // 変換の確定の Enter では移らない (Safari は確定のあとに keyCode 229 で来る)
        if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        onEnter();
      }}
      disabled={disabled}
      placeholder="題名"
      className="mt-2 block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[1.5rem]! font-bold leading-snug outline-offset-4 placeholder:text-slate-500 md:text-[1.875rem]!"
    />
  );
}

const FORMATS: { kind: FormatKind; label: string }[] = [
  { kind: "heading", label: "見出し" },
  { kind: "bold", label: "太字" },
  { kind: "quote", label: "引用" },
];

/** 本文の上のボタン。選んでいる所 (無ければカーソルの行) に効く */
export function FormatBar({
  editor,
  disabled,
  className,
  children,
}: {
  editor: RefObject<MarkdownEditorHandle | null>;
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div role="toolbar" aria-label="本文の書式" className={cn("mb-2 flex flex-wrap gap-1.5", className)}>
      {children}
      {FORMATS.map((f) => (
        <button
          key={f.kind}
          type="button"
          disabled={disabled}
          // 本文の選択とスマホのキーボードを保つ
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.current?.format(f.kind)}
          className="chip disabled:opacity-50"
        >
          {f.label}
        </button>
      ))}
    </div>
  );
}
