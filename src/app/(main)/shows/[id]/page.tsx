import { notFound } from "next/navigation";
import type { ClearanceLevel } from "@prisma/client";
import { auth } from "@/lib/auth";
import { SendToStudio } from "@/components/send-to-studio";
import { getEpisode, listEpisodes } from "@/lib/domain/shows";
import { SHOWS } from "@/lib/progress/shows";
import { formatDateJa } from "@/lib/utils";
import Link from "next/link";
import { EpisodeList, minutes } from "../episode-list";
import { ShowPlayer } from "./show-player";

export default async function EpisodePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) notFound();
  const { id } = await params;
  const clearance = session.user.clearance as ClearanceLevel;
  const [found, all] = await Promise.all([getEpisode(clearance, id), listEpisodes(clearance)]);
  if (!found) notFound();
  const { episode: e, driveId, scenes } = found;
  const title = e.name;
  const others = all.filter((o) => o.id !== id && Math.abs(o.no - e.no) <= 2);
  return (
    <div className="measure-page">
      <ShowPlayer driveId={driveId} poster={e.thumbnailUrl} title={title} scenes={scenes}>
        <header className="page-header mt-5 !mb-0">
          <p className="kicker">
            <span className="font-bold">{SHOWS[e.show].label} {e.no}回</span>
            <span>{formatDateJa(e.date)}</span>
            <span>{minutes(e.durationSec)}</span>
          </p>
          <h1>{title}</h1>
        </header>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Link href={`/video-scenes/${e.id}`} className="btn">場面を切り抜く</Link>
          <SendToStudio assetId={e.id} caption={title} variant="button" quiet />
          <Link href={`/assets/${e.id}`} className="chip">素材の詳細</Link>
        </div>
      </ShowPlayer>
      <section className="mt-10">
        <div className="section-head section-head--rule !mb-0">
          <h2>前後の回</h2>
          <Link href="/shows" className="section-link">すべて見る →</Link>
        </div>
        <EpisodeList episodes={others} />
      </section>
    </div>
  );
}
