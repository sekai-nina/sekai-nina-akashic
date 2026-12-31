import { z } from "zod";
import { auth } from "@/lib/auth";
import { saveReadingMark } from "@/lib/domain/reading-marks";

const Body = z.object({
  shelf: z.enum(["blog", "talk", "video"]),
  itemKey: z.string().min(1).max(64),
  read: z.boolean(),
  unread: z.boolean().optional(),
  position: z.number().int().min(0).max(1_000_000),
  via: z.string().max(200),
});

/** 読んだ所を残す。画面を離れるときにも送る (keepalive) ので、画面を描き直す Server Action にしない */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  // ほかのサイトのフォームからは送れない形だけを受ける
  if (!request.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "Bad Request" }, { status: 415 });
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad Request" }, { status: 400 });
  const ok = await saveReadingMark(session.user, body.data);
  return Response.json({ ok }, { status: ok ? 200 : 404, headers: { "Cache-Control": "no-store" } });
}
