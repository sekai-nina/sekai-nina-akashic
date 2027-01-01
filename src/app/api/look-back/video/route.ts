import { auth } from "@/lib/auth";
import { liveOfRecording } from "@/lib/domain/live-song-clips";
import { listVideosFor } from "@/lib/domain/watch-videos";
import { frameDay } from "@/lib/live/frames";
import { findVideo, metaText, videoHref, videoTitle, type WatchVideo } from "@/lib/watch/video";
import { isLiveVideo, watchGroup } from "@/lib/watch/groups";
import { todayJst } from "@/lib/utils";

/** 最後に開いた動画の題と行き先 (「続き」に出す)。番組などの動画か、ライブの元の動画。見えなくなったものは 404 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id");
  const send = (body: { title: string; meta: string; href: string }) => Response.json(body, { headers: { "Cache-Control": "no-store" } });
  const video = id && findVideo(await listVideosFor(session.user), id);
  const sendVideo = (v: WatchVideo) => send({ href: videoHref(v), title: videoTitle(v), meta: [watchGroup(v.group)?.name, metaText(v, todayJst().slice(0, 4))].filter(Boolean).join("　") });
  if (video && !isLiveVideo(video)) return sendVideo(video);
  // 曲ごとに切った動画のあるライブは、その画面へ戻る
  const live = id ? await liveOfRecording(session.user, id) : null;
  if (live) return send({ href: `/lives/${live.id}/watch?v=${encodeURIComponent(id!)}`, title: live.name, meta: ["ライブ", `${frameDay(live.date)}${live.label ? ` ${live.label}` : ""}`].join("　") });
  if (video) return sendVideo(video);
  return Response.json({ error: "動画が見つかりません" }, { status: 404 });
}
