"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { HITOKOTO_MAX, hitokotoError, cleanHitokoto, hitokotoLength, type HitokotoState } from "@/lib/articles/hitokoto";
import type { SuggestHitokotoResult } from "@/lib/domain/article-hitokoto-ai";
import { cn, HITOKOTO_STATE_LABELS } from "@/lib/utils";

/**
 * スナップの「ひとこと」の欄。記事の編集画面・作業台 (記事が無いとき) の、タグのすぐ下に出す。
 * 空の欄は「なし」(サイトに出さない)、まだ書いていないものは null で分ける
 */
export function HitokotoField({
  value,
  state,
  onChange,
  suggest,
  disabled,
  labelClassName,
}: {
  value: string | null;
  state: HitokotoState;
  onChange(value: string, by: "hand" | "ai"): void;
  suggest(): Promise<SuggestHitokotoResult>;
  disabled?: boolean;
  labelClassName?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);
  const error = value === null ? null : hitokotoError(cleanHitokoto(value));
  const none = value !== null && cleanHitokoto(value) === "";
  const label = none && state === "ok" ? HITOKOTO_STATE_LABELS.none : HITOKOTO_STATE_LABELS[state];

  async function askAi() {
    setBusy(true);
    setNote(null);
    const r = await suggest().catch((): SuggestHitokotoResult => ({ ok: false, error: "通信に失敗しました。もう一度押してください" }));
    setBusy(false);
    if (!r.ok) return setNote({ error: true, text: r.error });
    const same = value !== null && r.hitokoto === cleanHitokoto(value);
    if (!same) onChange(r.hitokoto, "ai");
    setNote({ error: false, text: `${same ? "AI の答えは、いまと同じでした。" : r.hitokoto ? "AI が書きました。" : "AI は「なし」と答えました。"}${r.concern}` });
  }

  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <label htmlFor="hitokoto" className={labelClassName}>
          ひとこと
        </label>
        <span className={cn("text-xs", state === "stale" || state === "unconfirmed" ? "font-medium text-amber-700" : "text-slate-500")}>{label}</span>
      </div>
      <div className="flex items-center gap-2">
        <input
          id="hitokoto"
          type="text"
          value={value ?? ""}
          onChange={(e) => {
            setNote(null);
            onChange(e.target.value, "hand");
          }}
          onKeyDown={(e) => {
            // 欄で Enter を押しても記事を保存しない
            if (e.key === "Enter") e.preventDefault();
          }}
          disabled={disabled || busy}
          placeholder={none ? "なし" : "例: 一番は餅巾着"}
          aria-invalid={!!error}
          aria-describedby="hitokoto-note"
          className="w-full min-w-0 rounded border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
        />
        <span className={cn("shrink-0 text-xs tabular-nums", error ? "text-red-600" : "text-slate-400")}>
          {hitokotoLength(cleanHitokoto(value ?? ""))}/{HITOKOTO_MAX}
        </span>
      </div>
      <div id="hitokoto-note" className="mt-1 space-y-1 text-xs text-slate-500">
        {error && <p className="text-red-600">{error}</p>}
        {note && (
          <p role={note.error ? "alert" : "status"} className={note.error ? "text-red-600" : "text-slate-700"}>
            {note.text}
          </p>
        )}
        <p>サイトで題に添えて出す短い言葉です。空にすると「なし」になります</p>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={askAi}
          disabled={disabled || busy}
          className="inline-flex min-h-8 items-center gap-1 rounded-full border border-indigo-200 bg-white px-2 text-xs text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
          {busy ? "書いています…" : value === null ? "AI に書いてもらう" : "AI に書き直してもらう"}
        </button>
        {value === null && (
          <button
            type="button"
            onClick={() => onChange("", "hand")}
            disabled={disabled || busy}
            className="min-h-8 rounded-full border border-slate-300 px-2 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            なしにする
          </button>
        )}
      </div>
    </div>
  );
}
