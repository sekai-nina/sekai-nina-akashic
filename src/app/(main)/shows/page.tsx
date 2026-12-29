import { notFound } from "next/navigation";
import Link from "next/link";
import type { ClearanceLevel } from "@prisma/client";
import { auth } from "@/lib/auth";
import { listEpisodes } from "@/lib/domain/shows";
import { SHOWS } from "@/lib/progress/shows";
import { EpisodeList } from "./episode-list";

export default async function ShowsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const session = await auth();
  if (!session?.user) notFound();
  const { show } = await searchParams;
  const all = await listEpisodes(session.user.clearance as ClearanceLevel);
  const episodes = show ? all.filter((e) => e.show === show) : all;
  const tabs = [
    { key: undefined, label: "すべて" },
    { key: "hinaai", label: SHOWS.hinaai.label },
    { key: "madamada", label: SHOWS.madamada.label },
  ];
  return (
    <div className="measure-page">
      <header className="page-header">
        <h1>番組</h1>
        <p className="count">{episodes.length}回</p>
      </header>
      <nav aria-label="番組" className="tab-row">
        {tabs.map((t) => (
          <Link key={t.label} href={t.key ? `/shows?show=${t.key}` : "/shows"} aria-current={show === t.key ? "page" : undefined} className="tab">
            {t.label}
          </Link>
        ))}
      </nav>
      <EpisodeList episodes={episodes} />
    </div>
  );
}
