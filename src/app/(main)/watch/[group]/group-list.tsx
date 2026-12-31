"use client";

import { useDeferredValue, useMemo } from "react";
import { Search } from "lucide-react";
import { useReturnState } from "@/components/use-return-state";
import { findVideos, type WatchVideo } from "@/lib/watch/video";
import { VideoYears } from "../video-years";

/** これより少なければ、探す欄を出さない */
const SEARCH_FROM = 10;

export function GroupList({ path, videos, thisYear }: { path: string; videos: WatchVideo[]; thisYear: string }) {
  const [text, setText] = useReturnState(path, "q", "");
  const query = useDeferredValue(text.trim());
  const found = useMemo(() => findVideos(videos, query), [videos, query]);
  return (
    <>
      {videos.length >= SEARCH_FROM && (
        <label className="search-box mb-8 max-w-[600px]">
          <Search size={20} strokeWidth={1.8} aria-hidden />
          <span className="sr-only">題名・年でさがす</span>
          <input type="search" placeholder="題名・年でさがす" value={text} onChange={(e) => setText(e.target.value)} className="pr-4" />
        </label>
      )}
      <VideoYears videos={found} thisYear={thisYear} />
      {found.length === 0 && <p className="empty">{query ? `「${query}」は見つかりません。` : "見られる動画はまだありません。"}</p>}
    </>
  );
}
