"use client";

import { useState, useTransition } from "react";
import type { ArticleTemplate } from "@prisma/client";
import { Loader2 } from "lucide-react";
import { setTemplateAction } from "@/app/(main)/dossiers/[id]/article/actions";
import { useStudio } from "../studio-context";

/**
 * 記事の種類 (記事ができる前だけ)。選ぶとすぐ変わる。**本文には触らない** (案内を描き替えるだけ)。
 * 種類で下の画面が入れ替わっても残るよう、`page.tsx` がいつも同じ場所に置く
 */
export function TypeBar({
  dossierId,
  current,
  options,
  action = setTemplateAction,
}: {
  dossierId: string;
  current: ArticleTemplate | null;
  options: { key: ArticleTemplate; label: string }[];
  /** 差し替え口 (画面の確認で架空データを流すときだけ渡す) */
  action?: typeof setTemplateAction;
}) {
  const studio = useStudio();
  const [previous, setPrevious] = useState<ArticleTemplate | null>(null);
  const [picked, setPicked] = useState<ArticleTemplate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = (t: ArticleTemplate) => options.find((o) => o.key === t)?.label ?? t;

  function change(next: ArticleTemplate, back = false) {
    if (next === current || pending) return;
    const from = current;
    setPicked(next);
    setError(null);
    startTransition(async () => {
      const res = await action(dossierId, next).catch(() => ({ ok: false as const, error: "通信に失敗しました。もう一度選んでください" }));
      if (!res.ok) return setError(res.error);
      setPrevious(back ? null : from);
      studio?.setTypeChanged(!back && from !== null);
    });
  }

  return (
    <div className="studio-body mb-3 space-y-2">
      <label className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        記事の種類
        <select
          value={(pending ? picked : current) ?? ""}
          onChange={(e) => e.target.value && change(e.target.value as ArticleTemplate)}
          disabled={pending}
          className="h-10 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800 disabled:opacity-60 md:h-8 md:text-xs"
        >
          {!current && <option value="">選んでください</option>}
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
        {pending && <Loader2 size={13} className="animate-spin" />}
      </label>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      {previous && current && !pending && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-xs text-slate-700">
          <p className="min-w-0 flex-1 basis-48">
            <span className="font-semibold">形を「{label(current)}」に変えました。</span>本文は変えていません。
          </p>
          <button type="button" onClick={() => change(previous, true)} className="min-h-9 rounded-full border border-slate-300 bg-white px-3 font-semibold hover:bg-slate-50">
            元の種類に戻す
          </button>
        </div>
      )}
    </div>
  );
}
