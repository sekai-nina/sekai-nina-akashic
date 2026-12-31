"use client";

import { useDeferredValue, useMemo } from "react";
import { Search } from "lucide-react";
import { replaceUrl } from "@/components/use-page-back";
import { useReturnState } from "@/components/use-return-state";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointPicker } from "@/components/viewpoint/viewpoint-picker";
import type { Viewpoint } from "@/lib/look-back/blogs";
import { countDone, countRead, matchesMark, needsViewpoint, stateChoices, type MarkFilter, type MarkState } from "@/lib/look-back/marks";
import type { WatchGroupKey } from "@/lib/watch/groups";
import { NO_VIDEO_MARK, VIDEO_STATE_LABELS, videoQuery, type VideoMark } from "@/lib/watch/marks";
import { findVideos, groupHref, type WatchVideo } from "@/lib/watch/video";
import look from "../../look-back/look-back.module.css";
import { useReads, withVideoReads } from "../../look-back/read-store";
import { StateChips } from "../../look-back/state-chips";
import { VideoYears } from "../video-years";

/** これより少なければ、探す欄を出さない */
const SEARCH_FROM = 10;

export function GroupList({
  group,
  short,
  videos,
  marks: saved,
  state: initial,
  viewpoints,
  current,
  canEditViewpoints,
  now,
  thisYear,
}: {
  group: WatchGroupKey;
  /** 短い動画の一覧 */
  short: boolean;
  videos: WatchVideo[];
  marks: Record<string, VideoMark>;
  state: MarkState;
  viewpoints: Viewpoint[];
  current: string | null;
  canEditViewpoints: boolean;
  /** 一覧を作った時刻。開いた 1 本の並びを、見進めても動かさないため */
  now: number;
  thisYear: string;
}) {
  const path = groupHref(group);
  const [text, setText] = useReturnState(path, "q", "");
  const [chosen, setChosen] = useReturnState(path, "state", initial);
  const { videos: reads, marks: done } = useReads();
  const marks = useMemo(() => withVideoReads(saved, { videos: reads, marks: done }), [saved, reads, done]);
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;
  // 観点なしでは「まだ / 済み」を決められない
  const state: MarkState = !picked && needsViewpoint(chosen) ? "all" : chosen;
  const query = useDeferredValue(text.trim());
  const pickedId = picked?.id ?? "";
  const found = useMemo(() => {
    const filter: MarkFilter = { state, viewpoint: pickedId, at: 0 };
    return findVideos(videos, query).filter((v) => matchesMark(marks[v.id] ?? NO_VIDEO_MARK, filter));
  }, [videos, marks, query, state, pickedId]);
  // 前に開いた一覧が手元から出たときも、いま見えている並びで見始める
  const seen = [...reads.values()].map((r) => Date.parse(r.seenAt));
  const via = videoQuery({ state, viewpoint: pickedId, at: Math.max(now, ...seen) });
  const rows = videos.map((v) => marks[v.id] ?? NO_VIDEO_MARK);
  const pick = (state: MarkState) => {
    setChosen(state);
    replaceUrl(groupHref(group, short, state === "all" ? "" : `state=${state}`));
  };

  return (
    <>
      {videos.length > 0 && (
        <div className="mb-8">
          <div className={look.lead}>
            <ViewpointPicker viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose} canEdit={canEditViewpoints} />
            <p className="meta">
              {picked && (
                <>
                  <b className={look.count}>{picked.name}</b> {countDone(rows, picked.id)} / {rows.length}
                  <span className="mx-2">・</span>
                </>
              )}
              見た {countRead(rows)} / {rows.length}
            </p>
          </div>
          <StateChips choices={stateChoices(VIDEO_STATE_LABELS, picked?.name ?? null)} state={state} onPick={pick} />
          {videos.length >= SEARCH_FROM && (
            <label className="search-box mt-4 max-w-[600px]">
              <Search size={20} strokeWidth={1.8} aria-hidden />
              <span className="sr-only">題名・年でさがす</span>
              <input type="search" placeholder="題名・年でさがす" value={text} onChange={(e) => setText(e.target.value)} className="pr-4" />
            </label>
          )}
        </div>
      )}
      <VideoYears videos={found} thisYear={thisYear} marks={marks} viewpoint={picked} via={via} />
      {found.length === 0 && <p className="empty">{query ? `「${query}」は見つかりません。` : videos.length > 0 ? "当てはまる動画はありません。" : "見られる動画はまだありません。"}</p>}
    </>
  );
}
