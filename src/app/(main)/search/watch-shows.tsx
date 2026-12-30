"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { LatestEpisode, WatchEpisode, WatchList } from "@/lib/domain/watch-episodes";
import { useReturnState } from "@/components/use-return-state";
import { rememberWatched, useLastWatched } from "./last-watched";
import { WatchPlayer } from "./watch-player";

/** 過去の回を 1 度に出す数 */
const PAGE = 10;

/** `2026-12-28` → `12/28` */
function monthDay(date: string): string {
  const [, m, d] = date.split("-");
  return `${Number(m)}/${Number(d)}`;
}

/** 検索の最初の画面の「番組」。押すと、画面を移らずに Drive の再生画面が開く */
export function WatchShows({ list, thisYear }: { list: WatchList; thisYear: string }) {
  const { latest, episodes } = list;
  const [open, setOpen] = useState<WatchEpisode | null>(null);
  const [show, setShow] = useReturnState<string | null>("/search", "show", null);
  const [count, setCount] = useReturnState("/search", "count", PAGE);
  const watchedIds = useLastWatched();

  // 見えなくなった回 (消した・機密を上げた) は、番号が端末に残っていても出さない
  const watched = useMemo(
    () => watchedIds.flatMap((id) => episodes.find((e) => e.assetId === id) ?? []),
    [watchedIds, episodes]
  );
  const past = useMemo(() => {
    const newest = new Set(latest.map((e) => e.assetId));
    return episodes.filter((e) => !newest.has(e.assetId) && (!show || e.show === show));
  }, [latest, episodes, show]);

  // 再生画面は履歴を 1 つ積んで開く。戻る (iOS のスワイプ・Android の戻る) で、検索の画面に残ったまま閉じるため
  const watch = useCallback((e: WatchEpisode) => {
    window.history.pushState(null, "");
    rememberWatched(e.assetId);
    setOpen(e);
  }, []);
  const close = useCallback(() => window.history.back(), []);
  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    const onPop = () => setOpen(null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [isOpen]);

  const rows = (items: WatchEpisode[]) => (
    <ul className="divide-y divide-slate-200 border-y border-slate-200">
      {items.map((e) => (
        <li key={e.assetId}>
          <button type="button" onClick={() => watch(e)} className="flex min-h-14 w-full items-center gap-3 py-2 text-left hover:bg-white/70">
            <span className="w-9 shrink-0 text-xs tabular-nums text-slate-500">
              {!e.date.startsWith(thisYear) && <span className="block">{e.date.slice(0, 4)}</span>}
              {monthDay(e.date)}
            </span>
            <span className="min-w-0 flex-1 text-sm text-slate-900">
              {e.show} {e.episode} 回　{e.subtitle}
            </span>
            <span className="shrink-0 px-1 text-sm font-semibold text-blue-600">見る</span>
          </button>
        </li>
      ))}
    </ul>
  );

  const shows = latest.map((e) => e.show);
  return (
    <div className="space-y-10">
      <section>
        <h2 className="mb-3 text-xl font-bold">番組の新しい回</h2>
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          {latest.map((e) => (
            <LatestCard key={e.assetId} episode={e} onWatch={watch} thisYear={thisYear} />
          ))}
        </div>
      </section>

      {watched.length > 0 && (
        <section>
          <h2 className="mb-3 text-xl font-bold">前に開いた回</h2>
          {rows(watched)}
        </section>
      )}

      {episodes.length > latest.length && (
        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
            <h2 className="text-xl font-bold">過去の回</h2>
            {shows.length > 1 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="番組で絞る">
                {[null, ...shows].map((s) => (
                  <button
                    key={s ?? "all"}
                    type="button"
                    aria-pressed={show === s}
                    onClick={() => {
                      setShow(s);
                      setCount(PAGE);
                    }}
                    className="chip"
                  >
                    {s ?? "すべて"}
                  </button>
                ))}
              </div>
            )}
          </div>
          {rows(past.slice(0, count))}
          {past.length > count && (
            <button
              type="button"
              onClick={() => setCount((c) => c + PAGE * 2)}
              className="btn-secondary mt-4 w-full"
            >
              もっと前の回（残り {past.length - count}）
            </button>
          )}
        </section>
      )}

      {open && <WatchPlayer episode={open} onClose={close} />}
    </div>
  );
}

function LatestCard({ episode: e, onWatch, thisYear }: { episode: LatestEpisode; onWatch: (e: WatchEpisode) => void; thisYear: string }) {
  return (
    <button type="button" onClick={() => onWatch(e)} className="card flex flex-col overflow-hidden text-left hover:border-blue-400">
      {e.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={e.thumbnailUrl} alt="" className="aspect-video w-full bg-slate-100 object-cover" />
      ) : (
        <span className="block aspect-video w-full bg-slate-100" />
      )}
      <span className="flex h-11 w-full items-center justify-center border-b border-slate-200 text-sm font-bold text-blue-600">見る</span>
      <span className="block p-3 sm:p-4">
        <span className="meta block">{e.showName}</span>
        <span className="mt-0.5 block font-bold">
          {e.episode} 回　{e.subtitle}
        </span>
        <span className="meta mt-1 block">{e.date.startsWith(thisYear) ? "" : `${e.date.slice(0, 4)}/`}{monthDay(e.date)}</span>
      </span>
    </button>
  );
}
