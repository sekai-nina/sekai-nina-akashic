"use client";

import { useId } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export interface TalkStopItem {
  shortId: string;
  title: string;
  copies: string[];
}

/**
 * トークと同じ文がある記事を 1 本ずつ見せ、「直す」(初め) か「それでも出す」を選んでもらう。
 * push の画面・記事の「公開する」・ふぃたんの確認カードで同じものを使う。`allowed` は「それでも出す」を選んだ記事
 */
export function TalkStopChoices({
  stops,
  allowed,
  onChange,
  disabled,
}: {
  stops: readonly TalkStopItem[];
  allowed: readonly string[];
  onChange: (allowed: string[]) => void;
  disabled?: boolean;
}) {
  const group = useId();
  return (
    <div className="space-y-2">
      {stops.map((s) => {
        const on = allowed.includes(s.shortId);
        const others = allowed.filter((id) => id !== s.shortId);
        const option = (label: string, checked: boolean, next: string[]) => (
          <label className={cn("inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border bg-white px-3 text-xs font-bold", checked ? "border-slate-900 text-slate-900" : "border-slate-300 text-slate-500")}>
            <input type="radio" name={`${group}-${s.shortId}`} checked={checked} disabled={disabled} onChange={() => onChange(next)} className="h-4 w-4" />
            {label}
          </label>
        );
        return (
          <fieldset key={s.shortId} className="min-w-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950">
            <legend className="sr-only">{s.title} をどうするか</legend>
            <p className="break-words text-sm font-bold">{s.title}</p>
            <p className="mt-0.5 text-xs">トークと同じ文が {s.copies.length} か所あります</p>
            <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
              {s.copies.map((c, i) => (
                <li key={i} className="break-words border-l-2 border-amber-400 pl-2 text-xs leading-5">
                  {c}
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {option("直す", !on, others)}
              {option("それでも出す", on, [...others, s.shortId])}
              {!on && (
                <Link href={`/articles/${s.shortId}/edit`} className="inline-flex min-h-11 items-center text-xs font-medium underline">
                  直しに行く
                </Link>
              )}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
