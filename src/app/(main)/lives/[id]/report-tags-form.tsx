"use client";

import { useState, useTransition } from "react";
import { updateLiveAction } from "../actions";

const inputCls =
  "w-full px-2 py-1 rounded-md border border-slate-200 bg-white text-sm text-slate-900 outline-none focus:border-slate-400";

/**
 * X レポ収集のハッシュタグ (#150)。本人の名前か呼び名のどれかと、タグのどれかが入った投稿を集める。
 * 空なら #坂井新奈 だけ (`src/lib/live/report-query.ts`)。
 * `editedQuery` は、収集の条件が人の手直しのときの検索文。タグを保存しても変わらない
 */
export function ReportTagsForm({
  liveId,
  tags,
  description,
  editedQuery,
}: {
  liveId: string;
  tags: string[];
  /** 今の条件で何が集まるか */
  description: string;
  editedQuery: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState(tags.map((t) => `#${t}`).join(" "));
  const [rebuild, setRebuild] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  function save() {
    const next = text
      .split(/[\s,、]+/)
      .map((t) => t.trim().replace(/^#/, ""))
      .filter(Boolean);
    setMsg("保存中…");
    startTransition(async () => {
      const res = await updateLiveAction(liveId, { reportTags: next, ...(editedQuery && rebuild ? { rebuildReportQuery: true } : {}) });
      if (!res.ok) return setMsg(`エラー: ${res.error}`);
      setRebuild(false);
      setMsg(editedQuery && !rebuild ? "保存しました (集める条件は手直しのまま)" : "保存しました (集める条件も更新)");
    });
  }

  return (
    <div className="mb-3">
      <label className="block text-[11px] text-slate-500 mb-0.5" htmlFor="live-report-tags">
        ハッシュタグ (空白区切り。空なら #坂井新奈 だけで集めます)
      </label>
      <div className="flex gap-2">
        <input
          id="live-report-tags"
          className={inputCls}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="#MONSTER_GROOVE #日向坂46宮城"
          disabled={pending}
        />
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="h-8 px-3 rounded-md border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 shrink-0"
        >
          保存
        </button>
      </div>
      {editedQuery ? (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
          <p>集める条件は手直しされています。ハッシュタグを保存しても、この条件のままです。</p>
          <p className="mt-1 break-all font-mono text-[10px]">{editedQuery}</p>
          <label className="mt-1.5 flex items-center gap-1.5">
            <input type="checkbox" checked={rebuild} onChange={(e) => setRebuild(e.target.checked)} disabled={pending} />
            保存するとき、手直しを消してハッシュタグから組み直す
          </label>
        </div>
      ) : (
        <p className="mt-1 text-[11px] text-slate-500 break-words">集めるもの: {description}</p>
      )}
      {msg && (
        <p role="status" className="text-[11px] text-slate-500 mt-1">
          {msg}
        </p>
      )}
    </div>
  );
}
