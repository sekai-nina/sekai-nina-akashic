import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { listWatchVideos, livesOfDiscs } from "@/lib/domain/watch-videos";
import { todayJst } from "@/lib/utils";
import { videoHref } from "@/lib/watch/video";
import { Player } from "./player";

export const metadata = { title: "動画" };

/** 1 本の動画を見る。右 (スマホは下) に、同じまとまりの一覧 */
export default async function WatchVideoPage({ params }: { params: Promise<{ group: string; id: string }> }) {
  const [{ group, id }, session] = await Promise.all([params, auth()]);
  if (!session?.user) notFound();
  const all = await listWatchVideos(session.user.clearance);
  const video = all.find((v) => v.id === id || v.same?.includes(id));
  if (!video) notFound();
  // タグを付けて別のまとまりに移ったあとの前の URL と、同じ動画の別の素材の URL
  if (video.group !== group || video.id !== id) redirect(videoHref(video));
  const videos = all.filter((v) => v.group === video.group && v.clip === video.clip);
  const lives = video.group === "bluray" ? await livesOfDiscs(session.user.clearance, videos.map((v) => v.id)) : {};
  return <Player initialId={id} group={video.group} videos={videos} lives={lives} thisYear={todayJst().slice(0, 4)} />;
}
