import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/api-auth";
import type { ClearanceLevel } from "@prisma/client";
import { CAPTION_WORKER_PERMISSION, listPendingYoutubeCaptions, saveYoutubeCaption } from "@/lib/domain/video-captions";

export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store" };
const YT_ID = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
const Input = z.union([
  z.object({ youtubeId: YT_ID, source: z.enum(["youtube", "youtube_auto"]), json3: z.object({ events: z.array(z.unknown()) }).passthrough() }),
  z.object({ youtubeId: YT_ID, error: z.string().min(1).max(500) }),
]);

/**
 * 字幕がまだの YouTube 動画 (sakura の字幕ワーカー用)。`?limit=` (1〜200、既定 50)
 * キーは `caption_worker` だけ (`docs/article-studio-design.md` の「字幕」)
 */
export async function GET(request: Request) {
  const actor = await requireApiAuth(request, [CAPTION_WORKER_PERMISSION, "write"]);
  if (actor instanceof NextResponse) return actor;
  const limit = Math.min(200, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 50));
  const videos = await listPendingYoutubeCaptions(actor.clearance as ClearanceLevel, limit);
  return NextResponse.json({ videos }, { headers });
}

/** 取った字幕 (json3 のまま) か、取れなかった理由を送る */
export async function POST(request: Request) {
  const actor = await requireApiAuth(request, [CAPTION_WORKER_PERMISSION, "write"]);
  if (actor instanceof NextResponse) return actor;
  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > 4_000_000) return NextResponse.json({ error: "字幕が大きすぎます" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "JSON の形式が違います" }, { status: 400 });
  }
  const parsed = Input.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "送る形が違います" }, { status: 400 });
  const { youtubeId, ...rest } = parsed.data;
  const result = await saveYoutubeCaption(actor.clearance as ClearanceLevel, youtubeId, "error" in rest ? { error: rest.error } : { source: rest.source, json3: rest.json3 });
  return NextResponse.json(result, { headers });
}
