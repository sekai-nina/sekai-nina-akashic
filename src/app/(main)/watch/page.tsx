import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { listWatchVideos } from "@/lib/domain/watch-videos";
import { todayJst } from "@/lib/utils";
import { isLiveVideo } from "@/lib/watch/groups";
import { WatchHome } from "./watch-home";
import { LookBackTabs } from "../look-back/look-back-tabs";

export const metadata = { title: "番組を見返す" };

/** 番組・YouTube・配信を見返す入口 (docs/watch-design.md)。ライブは `/lives` */
export default async function WatchPage() {
  const session = await auth();
  if (!session?.user) notFound();
  const videos = (await listWatchVideos(session.user.clearance)).filter((v) => !isLiveVideo(v));
  return (
    <div className="measure-page">
      <LookBackTabs current="watch" />
      {videos.length > 0 ? <WatchHome videos={videos} thisYear={todayJst().slice(0, 4)} /> : <p className="empty">見られる動画はまだありません。</p>}
    </div>
  );
}
