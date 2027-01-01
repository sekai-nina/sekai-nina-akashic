import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listSongClipPlaces } from "@/lib/domain/live-song-clips";
import { listLiveCovers } from "@/lib/domain/live-thumbs";
import { listWatchLives } from "@/lib/domain/live-watch";
import { listVideoMarks } from "@/lib/domain/watch-marks";
import { listMiniLiveVideos } from "@/lib/domain/watch-videos";
import { clipsOfShow, daysText, showName, venueText, watchHref, type WatchLive } from "@/lib/live/watch";
import { parseMarkFilter } from "@/lib/look-back/marks";
import { formatJpDateRange } from "@/lib/utils";
import { versionsOf, videoHref, type WatchVideo } from "@/lib/watch/video";
import { LookBackTabs } from "../look-back/look-back-tabs";
import { LiveList, type LiveListRow } from "./live-list";

export const metadata = { title: "ライブ" };

/** 元の全編の動画 (1 公演に 1 本) と、ミニライブの全編の映像 */
const recordingsOf = (places: { videoAssetId: string | null }[], videos: WatchVideo[]) => [...new Set([...places.flatMap((p) => p.videoAssetId ?? []), ...videos.map((v) => v.id)])];

/** 「見返す」のライブのタブ。ライブを見返す入口 (docs/live-songs.md)。記事作りの一覧は `/lives/work` */
export default async function LivesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, sp] = await Promise.all([auth(), searchParams]);
  if (!session?.user) notFound();
  const user = session.user;
  const canEdit = user.role !== "viewer";
  const placesPromise = listSongClipPlaces(user);
  const wholePromise = listMiniLiveVideos(user);
  const [lives, places, covers, { marks }, viewpoints, whole] = await Promise.all([
    listWatchLives(user),
    placesPromise,
    listLiveCovers(user),
    Promise.all([placesPromise, wholePromise]).then(([places, whole]) => listVideoMarks(user, recordingsOf(places, whole.flatMap(versionsOf)).map((id) => ({ id })))),
    listViewpoints(user.clearance),
    wholePromise,
  ]);

  const row = (l: WatchLive): LiveListRow => {
    const dates = l.performances.map((p) => p.date);
    const performances = l.performances.map((p, i) => {
      const clips = clipsOfShow(l.performances, i, places.filter((c) => c.liveId === l.id));
      return { name: showName(l.performances, i), date: p.date, label: p.label, songs: p.setlist.map((s, n) => ({ title: s.title, video: clips[n] !== null })) };
    });
    const videos = whole.filter((v) => v.live === l.id).flatMap(versionsOf);
    return {
      id: l.id,
      href: watchHref(l.id),
      name: l.name,
      year: dates[0]?.slice(0, 4) ?? "",
      period: dates.length > 0 ? formatJpDateRange(dates[0], dates[dates.length - 1]) : "公演未設定",
      days: daysText(dates),
      venue: venueText(l.performances.map((p) => p.venue)),
      performances,
      recordings: recordingsOf(places.filter((c) => c.liveId === l.id), videos),
      whole: videos.map((v) => v.cut!),
      cover: covers[l.id] ?? null,
      images: l.outfits.flatMap((o) => (o.imageUrl ? [o.imageUrl] : [])).slice(0, 3),
    };
  };

  // ライブの登録がまだ無いミニライブも、映像が入ったら出す。押すと、そのまま映像を見る画面が開く
  const loose = whole.filter((v) => !v.live).map((v): LiveListRow => {
    const videos = versionsOf(v);
    return {
      id: v.id,
      href: videoHref(v),
      name: v.title,
      year: v.date?.slice(0, 4) ?? "",
      period: v.date ? formatJpDateRange(v.date, v.date) : "",
      days: v.date ? daysText([v.date]) : "",
      venue: "",
      performances: v.date ? [{ name: "", date: v.date, label: "", songs: [] }] : [],
      recordings: videos.map((x) => x.id),
      whole: videos.map((x) => x.cut!),
      cover: null,
      images: [],
    };
  });
  const first = (l: LiveListRow) => l.performances[0]?.date ?? "";
  const rows = [...lives.map(row), ...loose].sort((a, b) => first(b).localeCompare(first(a)));

  return (
    <div className="measure-page tap-scope">
      <LookBackTabs current="lives">
        {canEdit && (
          <Link href="/lives/work" prefetch={false} className="section-link">
            ライブの記事を作る
          </Link>
        )}
      </LookBackTabs>
      <LiveList rows={rows} marks={marks} state={parseMarkFilter(sp).state} viewpoints={viewpoints} current={await currentViewpoint(viewpoints)} canSeeVideo={canEdit} canEditViewpoints={user.role === "admin"} />
    </div>
  );
}
