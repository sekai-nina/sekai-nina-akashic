import { auth } from "@/lib/auth";
import { liveOfRecording } from "@/lib/domain/live-song-clips";
import { listWatchVideos } from "@/lib/domain/watch-videos";
import { frameDay } from "@/lib/live/frames";
import { metaText, videoHref, videoTitle } from "@/lib/watch/video";
import { watchGroup } from "@/lib/watch/groups";
import { todayJst } from "@/lib/utils";

/** 最後に開いた動画の題と行き先 (「続き」に出す)。番組などの動画か、ライブの元の動画。見えなくなったものは 404 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id");
  const send = (body: { title: string; meta: string; href: string }) => Response.json(body, { headers: { "Cache-Control": "no-store" } });
  const video = id && (await listWatchVideos(session.user.clearance)).find((v) => v.id === id);
  if (video) return send({ href: videoHref(video), title: videoTitle(video), meta: [watchGroup(video.group)?.name, metaText(video, todayJst().slice(0, 4))].filter(Boolean).join("　") });
  const live = id ? await liveOfRecording(session.user, id) : null;
  if (live) return send({ href: `/lives/${live.id}/watch?v=${encodeURIComponent(id!)}`, title: live.name, meta: ["ライブ", `${frameDay(live.date)}${live.label ? ` ${live.label}` : ""}`].join("　") });
  return Response.json({ error: "動画が見つかりません" }, { status: 404 });
}
