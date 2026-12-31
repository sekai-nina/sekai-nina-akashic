import { byYear, type WatchVideo } from "@/lib/watch/video";
import { VideoRow } from "./video-row";

/** 年ごとに分けた一覧 */
export function VideoYears({ videos, thisYear, withGroup }: { videos: WatchVideo[]; thisYear: string; withGroup?: boolean }) {
  return byYear(videos).map((y) => (
    <section key={y.label} className="mb-8">
      <div className="section-head section-head--rule !mb-0">
        <h2>{y.label}</h2>
      </div>
      <ul>
        {y.videos.map((v) => (
          <VideoRow key={v.id} video={v} thisYear={thisYear} withGroup={withGroup} />
        ))}
      </ul>
    </section>
  ));
}
