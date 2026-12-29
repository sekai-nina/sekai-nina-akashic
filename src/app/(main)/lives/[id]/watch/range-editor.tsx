"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { rangeProblem, type LiveSongClipView } from "@/lib/live/song-clips";
import { saveSongClipRangeAction } from "./actions";

/** 終わりを聞くときに、手前から流す秒 */
const TAIL_SEC = 4;
/** 頭を聞くときに流す秒 */
const HEAD_SEC = 5;

const delta = (now: number, was: number) => {
  const d = Math.round((now - was) * 10) / 10;
  return d === 0 ? "今のまま" : `${Math.abs(d).toFixed(1)}秒 ${d < 0 ? "早く" : "遅く"}`;
};

/**
 * 曲の頭と終わりを、聞きながら直す。変えるのは時刻だけで、動画は切り直さない。
 * 1 秒ずつ動かすと、その所を流す。保存を押すまでは何も変わらない
 */
export function RangeEditor({ clip, position, error, onError, onListen, onClose }: {
  clip: LiveSongClipView;
  /** 再生の位置 (ファイルの頭からの秒) */
  position: () => number;
  error: string;
  onError: (text: string) => void;
  onListen: (from: number, to: number) => void;
  onClose: (id: string, saved?: { headSec: number; endSec: number }) => void;
}) {
  const [head, setHead] = useState(clip.headSec);
  const [end, setEnd] = useState(clip.endSec);
  const [saving, save] = useTransition();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);

  const listen = (which: "head" | "end", sec: number) => (which === "head" ? onListen(sec, Math.min(sec + HEAD_SEC, clip.durationSec)) : onListen(Math.max(0, sec - TAIL_SEC), sec));
  const move = (which: "head" | "end", sec: number, play: boolean) => {
    const to = Math.min(Math.max(0, sec), clip.durationSec);
    onError("");
    (which === "head" ? setHead : setEnd)(to);
    if (play) listen(which, to);
  };

  const range = { headMs: Math.round(head * 1000), endMs: Math.round(end * 1000) };
  const changed = range.headMs !== Math.round(clip.headSec * 1000) || range.endMs !== Math.round(clip.endSec * 1000);
  const problem = rangeProblem(range, Math.round(clip.durationSec * 1000));

  return (
    <div ref={box} tabIndex={-1} className="mt-2 rounded-lg border border-slate-200 bg-white p-3" role="group" aria-label="曲の頭と終わりを直す">
      {(["head", "end"] as const).map((which) => {
        const [name, now, was] = which === "head" ? ["曲の頭", head, clip.headSec] : ["曲の終わり", end, clip.endSec];
        return (
          <div key={which} className="mb-2">
            <p className="flex items-baseline justify-between gap-2 text-sm">
              <span className="font-bold">{name}</span>
              <span className="meta" aria-live="polite">{delta(now, was)}</span>
            </p>
            <div className="mt-1 grid grid-cols-[1fr_1fr_1.9fr_1fr] gap-1.5">
              <Small disabled={saving} onClick={() => move(which, now - 1, true)} label={`${name}を1秒早く`}>−1秒</Small>
              <Small disabled={saving} onClick={() => move(which, now + 1, true)} label={`${name}を1秒遅く`}>＋1秒</Small>
              <Small disabled={saving} onClick={() => move(which, position(), false)} label={`いまの所を${name}にする`}>いまの所にする</Small>
              <Small disabled={saving} onClick={() => listen(which, now)} label={`${name}を聞く`}>聞く</Small>
            </div>
          </div>
        );
      })}
      {(error || problem) && <p className="mb-2 text-sm text-red-700" role="alert">{error || problem}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn"
          disabled={saving || !!problem}
          onClick={() =>
            save(async () => {
              const r = await saveSongClipRangeAction(clip.id, range).catch(() => ({ ok: false as const, error: "保存できませんでした。もう一度押してください" }));
              onError(r.ok ? "" : r.error);
              if (r.ok) onClose(clip.id, { headSec: range.headMs / 1000, endSec: range.endMs / 1000 });
            })
          }
        >
          {saving ? "保存しています…" : changed ? "保存する" : "これで合っている"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => (onError(""), onClose(clip.id))} disabled={saving}>
          やめる
        </button>
        {changed && !saving && <span className="meta">まだ保存していません</span>}
      </div>
    </div>
  );
}

function Small({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} disabled={disabled} onClick={onClick} className="disabled:opacity-50 min-h-11 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-1 text-xs font-semibold hover:border-teal-500 hover:text-teal-600">
      {children}
    </button>
  );
}
