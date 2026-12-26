"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { fitanActions, useFitan } from "./store";

/** ふぃたんに渡す素材を選ぶ印。ペーンを開いている間だけ出る */
export function FitanPick({ id, title, className }: { id: string; title: string; className?: string }) {
  const { open, selected } = useFitan();
  if (!open) return null;
  const on = selected.includes(id);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={`「${title}」を選ぶ`}
      onClick={() => fitanActions.toggle(id)}
      // 押せる範囲は見た目より広くとる (スマホで指が外れて素材が開かないように)
      className={cn("flex h-10 w-10 items-center justify-center", className)}
    >
      <span
        className={cn(
          "flex h-6 w-6 items-center justify-center rounded-md border-2 border-white shadow-sm",
          on ? "bg-indigo-600 text-white" : "bg-slate-500/60 text-transparent",
        )}
      >
        <Check size={14} strokeWidth={3} />
      </span>
    </button>
  );
}
