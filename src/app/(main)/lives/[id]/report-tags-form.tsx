"use client";

import { useState, useTransition } from "react";
import { MAX_REPORT_MIN_LIKES } from "@/lib/live/report-query";
import { updateLiveAction } from "../actions";

const inputCls =
  "min-w-0 flex-1 basis-56 px-2 py-1 rounded-md border border-slate-200 bg-white text-sm text-slate-900 outline-none focus:border-slate-400";

/**
 * X レポ収集のハッシュタグ (#150)。本人の名前か呼び名のどれかと、タグのどれかが入った投稿を集める。
 * 空なら #坂井新奈 だけ (`src/lib/live/report-query.ts`)。
 * `editedQuery` は、収集の条件が人の手直しのときの検索文。タグを保存しても変わらない
 */
export function ReportTagsForm({
  liveId,
  tags,
  minLikes,
  description,
  editedQuery,
}: {
  liveId: string;
  tags: string[];
  /** 今の、いいね数の下限。null なら絞っていない */
  minLikes: number | null;
  /** 今の条件で何が集まるか */
  description: string;
  editedQuery: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState(tags.map((t) => `#${t}`).join(" "));
  const [likes, setLikes] = useState(minLikes === null ? "" : String(minLikes));
  const [rebuild, setRebuild] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  function save() {
    const next = text
      .split(/[\s,、]+/)
      .map((t) => t.trim().replace(/^#/, ""))
      .filter(Boolean);
    const min = likes.trim() === "" ? null : Number(likes);
    if (min !== null && (!Number.isInteger(min) || min < 1 || min > MAX_REPORT_MIN_LIKES)) {
      setMsg("いいねの数は 1 以上の整数で入れてください (空なら絞りません)");
      return;
    }
    // 手直しされた条件には入れられない (欄も止めてある)。組み直すときは、欄の値を入れ直す
    const withLikes = editedQuery ? rebuild : min !== minLikes;
    setMsg("保存中…");
    startTransition(async () => {
      const res = await updateLiveAction(liveId, { reportTags: next, ...(withLikes ? { reportMinLikes: min } : {}), ...(editedQuery && rebuild ? { rebuildReportQuery: true } : {}) });
      if (!res.ok) return setMsg(`エラー: ${res.error}`);
      setRebuild(false);
      setMsg(editedQuery && !rebuild ? "保存しました (集める条件は手直しのまま)" : "保存しました (集める条件も更新)");
    });
  }

  return (
    <div className="mb-3">
      <label className="block text-[0.72rem] text-slate-500 mb-0.5" htmlFor="live-report-tags">
        ハッシュタグ (空白区切り。空なら #坂井新奈 だけで集めます)
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="live-report-tags"
          className={inputCls}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="#MONSTER_GROOVE #日向坂46宮城"
          disabled={pending}
        />
        <label className="inline-flex items-center gap-1 text-xs text-slate-600 shrink-0">
          いいね
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_REPORT_MIN_LIKES}
            value={likes}
            onChange={(e) => setLikes(e.target.value)}
            placeholder="なし"
            disabled={pending || (!!editedQuery && !rebuild)}
            className="h-8 w-16 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-900 disabled:opacity-50"
          />
          以上
        </label>
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="h-8 px-3 rounded-full border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 shrink-0"
        >
          保存
        </button>
      </div>
      {editedQuery ? (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[0.72rem] text-amber-900">
          <p>集める条件は手直しされています。ハッシュタグを保存しても、この条件のままです。</p>
          <p className="mt-1 break-all font-mono text-[0.72rem]">{editedQuery}</p>
          <label className="mt-1.5 flex items-center gap-1.5">
            <input type="checkbox" checked={rebuild} onChange={(e) => setRebuild(e.target.checked)} disabled={pending} />
            保存するとき、手直しを消してハッシュタグから組み直す
          </label>
        </div>
      ) : (
        <p className="mt-1 text-[0.72rem] text-slate-500 break-words">集めるもの: {description}</p>
      )}
      {msg && (
        <p role="status" className="text-[0.72rem] text-slate-500 mt-1">
          {msg}
        </p>
      )}
    </div>
  );
}
