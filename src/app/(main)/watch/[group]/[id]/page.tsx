import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listVideoMarks } from "@/lib/domain/watch-marks";
import { listVideosFor, livesOfDiscs } from "@/lib/domain/watch-videos";
import { parseMarkFilter } from "@/lib/look-back/marks";
import { todayJst } from "@/lib/utils";
import { videoQuery } from "@/lib/watch/marks";
import { findVideo, versionsOf, videoHref } from "@/lib/watch/video";
import { Player } from "./player";

export const metadata = { title: "動画" };

/** 1 本の動画を見る。右 (スマホは下) に、同じまとまりの一覧 */
export default async function WatchVideoPage({ params, searchParams }: { params: Promise<{ group: string; id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ group, id }, sp, session] = await Promise.all([params, searchParams, auth()]);
  if (!session?.user) notFound();
  const user = session.user;
  const filter = parseMarkFilter(sp);
  const from = typeof sp.t === "string" && /^\d{1,5}$/.test(sp.t) ? Number(sp.t) : null;
  const all = await listVideosFor(user);
  const video = findVideo(all, id);
  if (!video) notFound();
  // タグを付けて別のまとまりに移ったあとの前の URL と、同じ動画の別の素材の URL
  if (video.group !== group || video.id !== id) redirect(videoHref(video, [videoQuery(filter), from !== null && `t=${from}`].filter(Boolean).join("&")));
  const videos = all.filter((v) => v.group === video.group && v.clip === video.clip);
  const [lives, { marks, clips }, viewpoints] = await Promise.all([
    video.group === "bluray" ? livesOfDiscs(user.clearance, videos.map((v) => v.id)) : Object.fromEntries(videos.flatMap(versionsOf).flatMap((v) => (v.live ? [[v.id, v.live]] : []))),
    listVideoMarks(user, videos),
    listViewpoints(user.clearance),
  ]);
  return (
    <Player
      initialId={id}
      from={from}
      group={video.group}
      videos={videos}
      lives={lives}
      marks={marks}
      clips={clips}
      filter={filter}
      viewpoints={viewpoints}
      current={await currentViewpoint(viewpoints)}
      canClip={user.role !== "viewer"}
      canEditViewpoints={user.role === "admin"}
      thisYear={todayJst().slice(0, 4)}
    />
  );
}
