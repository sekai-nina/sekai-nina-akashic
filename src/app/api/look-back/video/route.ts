import { auth } from "@/lib/auth";
import { listWatchVideos } from "@/lib/domain/watch-videos";
import { metaText, videoHref, videoTitle } from "@/lib/watch/video";
import { watchGroup } from "@/lib/watch/groups";
import { todayJst } from "@/lib/utils";

/** この端末で最後に開いた動画の題と行き先 (「続き」に出す)。見えなくなったものは 404 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id");
  const video = id && (await listWatchVideos(session.user.clearance)).find((v) => v.id === id);
  if (!video) return Response.json({ error: "動画が見つかりません" }, { status: 404 });
  return Response.json(
    { title: videoTitle(video), href: videoHref(video), meta: [watchGroup(video.group)?.name, metaText(video, todayJst().slice(0, 4))].filter(Boolean).join("　") },
    { headers: { "Cache-Control": "no-store" } }
  );
}
