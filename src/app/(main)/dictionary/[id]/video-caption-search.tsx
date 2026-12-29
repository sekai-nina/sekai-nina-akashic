"use client";

import { useState, useTransition } from "react";
import type { VideoCaptionHit } from "@/lib/domain/dictionary";
import { formatTime, youtubeTimeUrl } from "@/lib/video/watch";
import { formatDate } from "@/lib/utils";
import { searchVideoCaptionsAction, toggleExampleAction } from "../actions";
import { Highlight } from "../candidate-review";

/**
 * 動画の字幕 (YouTube) から語を探し、当たった行を使用例に足す。
 * 字幕は誰の発言か分からないので回数には入れない。▶ でその時刻を開いて本人の発言か確かめてから足す
 */
export function VideoCaptionSearch({
  entryId,
  headword,
  chosen,
  senseId,
  canEdit,
  onChanged,
}: {
  entryId: string;
  headword: string;
  /** 選んだ使用例の `assetId\ntext` */
  chosen: Set<string>;
  /** 足すときに付ける先 (null = ①) */
  senseId: string | null;
  canEdit: boolean;
  /** 使用例を足した・外したとき */
  onChanged?: () => void;
}) {
  const [query, setQuery] = useState(headword);
  const [hits, setHits] = useState<VideoCaptionHit[] | null>(null);
  const [searched, setSearched] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const search = (q: string) =>
    startTransition(async () => {
      const res = await searchVideoCaptionsAction(q);
      if (!res.ok) return setMsg(`エラー: ${res.error}`);
      setMsg(null);
      setHits(res.hits);
      setSearched(q);
    });

  const toggle = (h: VideoCaptionHit, on: boolean) =>
    startTransition(async () => {
      const res = await toggleExampleAction(entryId, { assetId: h.assetId, text: h.text, at: h.at, sec: h.sec, senseId }, on);
      setMsg(res.ok ? (on ? "使用例に足しました" : "使用例から外しました") : `エラー: ${res.error}`);
      if (res.ok) onChanged?.();
    });

  const videos = hits ? new Set(hits.map((h) => h.assetId)).size : 0;

  return (
    <div className="space-y-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          search(query);
        }}
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-teal-500 focus:outline-none"
          placeholder="字幕で探す語"
        />
        <button type="submit" disabled={pending} className="shrink-0 rounded-full border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          探す
        </button>
      </form>
      <p className="text-xs text-slate-500">
        字幕は誰の発言か分からないので回数には入りません。▶ で YouTube のその時刻を開いて本人の発言か確かめてから足してください。
        {hits && ` 「${searched}」は ${videos} 本・${hits.length} か所${hits.length >= 100 ? " (多いので新しい方から 100 か所)" : ""}`}
      </p>
      {msg && <p className="text-xs text-teal-700">{msg}</p>}
      {hits === null && (
        <button type="button" onClick={() => search(query)} disabled={pending} className="text-xs text-teal-700 underline disabled:opacity-50">
          {pending ? "探しています…" : `「${query}」を字幕から探す`}
        </button>
      )}
      {hits?.length === 0 && <p className="py-4 text-center text-xs text-slate-400">字幕に見つかりませんでした</p>}
      <ul className="space-y-2">
        {hits?.map((h) => {
          const on = chosen.has(`${h.assetId}\n${h.text}`);
          return (
            <li key={`${h.assetId}-${h.sec}-${h.line}`} className={`rounded border p-2 ${on ? "border-teal-300 bg-teal-50" : "border-slate-100 bg-slate-50"}`}>
              <div className="mb-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span>{h.at ? formatDate(h.at) : "日付なし"}</span>
                <span className="max-w-[14rem] truncate">{h.title}</span>
                <a href={youtubeTimeUrl(h.youtubeId, h.sec)} target="_blank" rel="noreferrer" className="font-medium text-teal-700 hover:underline">
                  ▶ {formatTime(h.sec)}
                </a>
                {canEdit && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => toggle(h, !on)}
                    className={`ml-auto rounded-full px-2 py-0.5 disabled:opacity-50 ${on ? "bg-teal-600 text-white" : "border border-slate-300 bg-white text-slate-600"}`}
                  >
                    {on ? "使用例にした" : "使用例に足す"}
                  </button>
                )}
              </div>
              <p className="break-all">
                {h.before && <span className="text-slate-400">{h.before} </span>}
                <Highlight text={h.line} term={searched} inline />
                {h.after && <span className="text-slate-400"> {h.after}</span>}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
