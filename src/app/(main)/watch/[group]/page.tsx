import Link from "next/link";
import { notFound } from "next/navigation";
import { PageBackLink } from "@/components/page-back-link";
import { auth } from "@/lib/auth";
import { listWatchVideos } from "@/lib/domain/watch-videos";
import { todayJst } from "@/lib/utils";
import { watchGroup } from "@/lib/watch/groups";
import { groupHref } from "@/lib/watch/video";
import { GroupList } from "./group-list";

export async function generateMetadata({ params }: { params: Promise<{ group: string }> }) {
  return { title: watchGroup((await params).group)?.name ?? "動画" };
}

/** 1 つの番組・まとまりの全部 */
export default async function WatchGroupPage({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Promise<{ clip?: string }> }) {
  const [{ group: key }, { clip }, session] = await Promise.all([params, searchParams, auth()]);
  const group = watchGroup(key);
  if (!session?.user || !group) notFound();
  const all = (await listWatchVideos(session.user.clearance)).filter((v) => v.group === group.key);
  const clips = all.filter((v) => v.clip);
  const short = clip === "1" && clips.length > 0;

  return (
    <div className="measure-page">
      <PageBackLink href="/watch" className="section-link mb-1">
        ← 動画へ
      </PageBackLink>
      <div className="page-header">
        <h1>{group.name}</h1>
      </div>
      {clips.length > 0 && (
        <nav aria-label="動画の長さ" className="mb-5 flex flex-wrap gap-1.5">
          <Link href={groupHref(group.key)} replace className="chip" aria-current={short ? undefined : "true"}>
            動画 {all.length - clips.length}
          </Link>
          <Link href={groupHref(group.key, true)} replace className="chip" aria-current={short ? "true" : undefined}>
            {group.clips} {clips.length}
          </Link>
        </nav>
      )}
      <GroupList key={String(short)} path={groupHref(group.key)} videos={short ? clips : all.filter((v) => !v.clip)} thisYear={todayJst().slice(0, 4)} />
    </div>
  );
}
