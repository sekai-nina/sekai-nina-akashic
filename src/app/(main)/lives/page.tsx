import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { listSongClipPlaces } from "@/lib/domain/live-song-clips";
import { listLiveCovers } from "@/lib/domain/live-thumbs";
import { listWatchLives } from "@/lib/domain/live-watch";
import { clipsOfShow, daysText, showName, venueText, type WatchLive } from "@/lib/live/watch";
import { formatJpDateRange } from "@/lib/utils";
import { LookBackTabs } from "../look-back/look-back-tabs";
import { LiveList, type LiveListRow } from "./live-list";

export const metadata = { title: "ライブ" };

/** 「見返す」のライブのタブ。ライブを見返す入口 (docs/live-songs.md)。記事作りの一覧は `/lives/work` */
export default async function LivesPage() {
  const session = await auth();
  if (!session?.user) notFound();
  const canEdit = session.user.role !== "viewer";
  const [lives, places, covers] = await Promise.all([listWatchLives(session.user), listSongClipPlaces(session.user), listLiveCovers(session.user)]);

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
      cover: covers[l.id] ?? null,
      images: l.outfits.flatMap((o) => (o.imageUrl ? [o.imageUrl] : [])).slice(0, 3),
    };
  };

  return (
    <div className="measure-page">
      <LookBackTabs current="lives">
        {canEdit && (
          <Link href="/lives/work" prefetch={false} className="section-link">
            ライブの記事を作る
          </Link>
        )}
      </LookBackTabs>
      <LiveList rows={lives.map(row)} canSeeVideo={canEdit} />
    </div>
  );
}
