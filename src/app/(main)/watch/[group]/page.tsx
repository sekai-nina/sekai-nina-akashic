import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageBackLink } from "@/components/page-back-link";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listVideoMarks } from "@/lib/domain/watch-marks";
import { listWatchVideos } from "@/lib/domain/watch-videos";
import { parseMarkFilter } from "@/lib/look-back/marks";
import { todayJst } from "@/lib/utils";
import { LIVE_HOME, watchGroup } from "@/lib/watch/groups";
import { groupHref } from "@/lib/watch/video";
import { GroupList } from "./group-list";

export async function generateMetadata({ params }: { params: Promise<{ group: string }> }) {
  return { title: watchGroup((await params).group)?.name ?? "動画" };
}

/** 1 つの番組・まとまりの全部 */
export default async function WatchGroupPage({ params, searchParams }: { params: Promise<{ group: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ group: key }, sp, session] = await Promise.all([params, searchParams, auth()]);
  const group = watchGroup(key);
  if (!session?.user || !group) notFound();
  if (group.live) redirect(LIVE_HOME);
  const user = session.user;
  const viewpointsPromise = listViewpoints(user.clearance);
  const all = (await listWatchVideos(user.clearance)).filter((v) => v.group === group.key);
  const clips = all.filter((v) => v.clip);
  const short = sp.clip === "1" && clips.length > 0;
  const videos = short ? clips : all.filter((v) => !v.clip);
  const [{ marks }, viewpoints] = await Promise.all([listVideoMarks(user, videos), viewpointsPromise]);
  const current = await currentViewpoint(viewpoints);

  return (
    <div className="measure-page tap-scope">
      <PageBackLink href="/watch" className="section-link mb-1">
        ← 番組へ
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
      <GroupList
        key={String(short)}
        group={group.key}
        short={short}
        videos={videos}
        marks={marks}
        state={parseMarkFilter(sp).state}
        viewpoints={viewpoints}
        current={current}
        canMark={user.role !== "viewer"}
        canEditViewpoints={user.role === "admin"}
        now={Date.now()}
        thisYear={todayJst().slice(0, 4)}
      />
    </div>
  );
}
