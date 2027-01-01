import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listSongClipPlaces, listSongClips } from "@/lib/domain/live-song-clips";
import { listLiveThumbs } from "@/lib/domain/live-thumbs";
import { getWatchLive, listWatchLives } from "@/lib/domain/live-watch";
import { listVideoMarks } from "@/lib/domain/watch-marks";
import { listMiniLiveVideos } from "@/lib/domain/watch-videos";
import { clipsOfShow, showName, watchHref } from "@/lib/live/watch";
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { versionsOf } from "@/lib/watch/video";
import { LiveWatch, type Elsewhere } from "./live-watch";

/** 1 本のライブを曲ごとに見返す (docs/live-songs.md)。動画は、押すまで読み込まない */
export default async function LiveWatchPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, session] = await Promise.all([params, auth()]);
  if (!session?.user) notFound();
  const user = session.user;
  const clipsPromise = listSongClips(user, id);
  const [found, clips, places, thumbs, { marks, clips: moments }, viewpoints, videos] = await Promise.all([
    getWatchLive(user, id),
    clipsPromise,
    listSongClipPlaces(user),
    listLiveThumbs(user, id),
    clipsPromise.then((c) => listVideoMarks(user, [...new Set(c.flatMap((x) => x.videoAssetId ?? []))].map((id) => ({ id })))),
    listViewpoints(user.clearance),
    listMiniLiveVideos(user),
  ]);
  if (!found) notFound();

  // 同じ曲を披露した、ほかのライブの動画。番号と呼び分けは、相手の今のセトリのもの
  const own = new Set(found.live.performances.flatMap((p) => p.setlist.map((s) => normalizeSongTitle(s.title))));
  const others = [...new Set(places.filter((c) => c.liveId !== id && own.has(normalizeSongTitle(c.title))).map((c) => c.liveId))];
  const elsewhere: Record<string, Elsewhere[]> = {};
  for (const live of others.length > 0 ? await listWatchLives(user, others) : [])
    live.performances.forEach((p, i) =>
      clipsOfShow(live.performances, i, places.filter((c) => c.liveId === live.id)).forEach((c, n) => {
        const key = normalizeSongTitle(p.setlist[n].title);
        if (c && own.has(key)) (elsewhere[key] ??= []).push({ name: live.name, show: showName(live.performances, i), href: watchHref(live.id, { date: p.date, label: p.label, no: n + 1 }) });
      })
    );

  return <LiveWatch live={found.live} worn={found.worn} clips={clips} thumbs={thumbs} whole={videos.filter((v) => v.live === id).flatMap(versionsOf)} elsewhere={elsewhere} moments={moments} marks={marks} viewpoints={viewpoints} current={await currentViewpoint(viewpoints)} canEdit={user.role !== "viewer"} canEditViewpoints={user.role === "admin"} />;
}
