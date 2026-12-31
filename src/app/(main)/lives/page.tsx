import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listSongClipPlaces } from "@/lib/domain/live-song-clips";
import { listLiveCovers } from "@/lib/domain/live-thumbs";
import { listWatchLives } from "@/lib/domain/live-watch";
import { listVideoMarks } from "@/lib/domain/watch-marks";
import { clipsOfShow, daysText, showName, venueText, type WatchLive } from "@/lib/live/watch";
import { parseMarkFilter } from "@/lib/look-back/marks";
import { formatJpDateRange } from "@/lib/utils";
import { LookBackTabs } from "../look-back/look-back-tabs";
import { LiveList, type LiveListRow } from "./live-list";

export const metadata = { title: "ライブ" };

/** 元の全編の動画。1 公演に 1 本 */
const recordingsOf = (places: { videoAssetId: string | null }[]) => [...new Set(places.flatMap((p) => p.videoAssetId ?? []))];

/** 「見返す」のライブのタブ。ライブを見返す入口 (docs/live-songs.md)。記事作りの一覧は `/lives/work` */
export default async function LivesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [session, sp] = await Promise.all([auth(), searchParams]);
  if (!session?.user) notFound();
  const user = session.user;
  const canEdit = user.role !== "viewer";
  const placesPromise = listSongClipPlaces(user);
  const [lives, places, covers, { marks }, viewpoints] = await Promise.all([
    listWatchLives(user),
    placesPromise,
    listLiveCovers(user),
    placesPromise.then((all) => listVideoMarks(user, recordingsOf(all).map((id) => ({ id })))),
    listViewpoints(user.clearance),
  ]);

  const row = (l: WatchLive): LiveListRow => {
    const dates = l.performances.map((p) => p.date);
    const performances = l.performances.map((p, i) => {
      const clips = clipsOfShow(l.performances, i, places.filter((c) => c.liveId === l.id));
      return { name: showName(l.performances, i), date: p.date, label: p.label, songs: p.setlist.map((s, n) => ({ title: s.title, video: clips[n] !== null })) };
    });
    return {
      id: l.id,
      name: l.name,
      year: dates[0]?.slice(0, 4) ?? "",
      period: dates.length > 0 ? formatJpDateRange(dates[0], dates[dates.length - 1]) : "公演未設定",
      days: daysText(dates),
      venue: venueText(l.performances.map((p) => p.venue)),
      performances,
      recordings: recordingsOf(places.filter((c) => c.liveId === l.id)),
      cover: covers[l.id] ?? null,
      images: l.outfits.flatMap((o) => (o.imageUrl ? [o.imageUrl] : [])).slice(0, 3),
    };
  };

  return (
    <div className="measure-page tap-scope">
      <LookBackTabs current="lives">
        {canEdit && (
          <Link href="/lives/work" prefetch={false} className="section-link">
            ライブの記事を作る
          </Link>
        )}
      </LookBackTabs>
      <LiveList rows={lives.map(row)} marks={marks} state={parseMarkFilter(sp).state} viewpoints={viewpoints} current={await currentViewpoint(viewpoints)} canSeeVideo={canEdit} canEditViewpoints={user.role === "admin"} />
    </div>
  );
}
