import type { ReactNode } from "react";
import { NO_VIDEO_MARK, type VideoMark } from "@/lib/watch/marks";
import { byYear, type WatchVideo } from "@/lib/watch/video";
import { VideoRow } from "./video-row";

/** 年ごとに分けた一覧。`marks` を渡すと、見た・クリップ・観点の印も出す */
export function VideoYears({
  videos,
  thisYear,
  withGroup,
  marks,
  viewpoint,
  via,
  endOf,
}: {
  videos: WatchVideo[];
  thisYear: string;
  withGroup?: boolean;
  marks?: Record<string, VideoMark>;
  viewpoint?: { id: string; name: string } | null;
  via?: string;
  /** 行の右に置くもの */
  endOf?: (v: WatchVideo) => ReactNode;
}) {
  return byYear(videos).map((y) => (
    <section key={y.label} className="mb-8">
      <div className="section-head section-head--rule !mb-0">
        <h2>{y.label}</h2>
      </div>
      <ul>
        {y.videos.map((v) => (
          <VideoRow key={v.id} video={v} thisYear={thisYear} withGroup={withGroup} mark={marks && (marks[v.id] ?? NO_VIDEO_MARK)} viewpoint={viewpoint} via={via} end={endOf?.(v)} />
        ))}
      </ul>
    </section>
  ));
}
