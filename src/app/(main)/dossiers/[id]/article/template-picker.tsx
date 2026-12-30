"use client";

import { useState, useTransition } from "react";
import type { ArticleTemplate } from "@prisma/client";
import { setTemplateAction } from "./actions";

/**
 * 記事テンプレートを選ぶ (#170)。一度決めると記事の型 (path のディレクトリ) が決まるので、
 * 記事を作った後は変えられない (domain 側で止める)。
 */
export function TemplatePicker({
  dossierId,
  current,
  suggested,
  options,
  locked,
  editable,
}: {
  dossierId: string;
  current: ArticleTemplate | null;
  /** 紐づく記事の型から推した既定値 */
  suggested: ArticleTemplate | null;
  options: { key: ArticleTemplate; label: string }[];
  /** 記事を作った後は変えられない */
  locked: boolean;
  /** ドシエの編集権限。無ければ決められない (保存もできない) */
  editable: boolean;
}) {
  const [value, setValue] = useState<ArticleTemplate | "">(current ?? suggested ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save() {
    if (!value) return;
    setMsg("保存中…");
    startTransition(async () => {
      const res = await setTemplateAction(dossierId, value).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      setMsg(null);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="text-xs text-slate-600">
        記事の種類
        <select
          value={value}
          onChange={(e) => setValue(e.target.value as ArticleTemplate | "")}
          disabled={pending || locked || !editable}
          className="ml-2 h-11 rounded-md border border-slate-300 bg-white px-2 text-base md:text-sm text-slate-800 disabled:opacity-60"
        >
          <option value="">選んでください</option>
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {!locked && editable && value && value !== current && (
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="btn"
        >
          {current ? "変更する" : "この種類にする"}
        </button>
      )}
      {locked && (
        <span className="text-[0.72rem] text-slate-500">記事を作った後は種類を変えられません</span>
      )}
      {!locked && !editable && (
        <span className="text-[0.72rem] text-slate-500">この企画の編集権限が無いので、種類の決定と保存はできません</span>
      )}
      {!current && suggested && value === suggested && (
        <span className="text-[0.72rem] text-slate-500">今の記事に合わせて選んであります</span>
      )}
      {msg && (
        <span role="status" className="text-xs text-slate-500">
          {msg}
        </span>
      )}
    </div>
  );
}
