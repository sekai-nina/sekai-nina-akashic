import { cookies } from "next/headers";
import { z } from "zod";
import { createClipAction, createMessageClipAction, deleteClipsAction, updateMediaClipAction } from "@/app/(main)/clips/actions";
import { chooseViewpointAction } from "@/app/(main)/look-back/viewpoint-actions";
import { setMaterialClipProgressAction, setVideoClipProgressAction } from "@/app/(main)/progress/material-actions";
import { auth } from "@/lib/auth";
import { MENTIONS_COOKIE } from "@/lib/domain/look-back-talks";
import type { WriteResult } from "@/lib/look-back/write";

const id = z.string().min(1).max(64);
const sec = z.number().int().min(0).max(86_400).nullable();
const Body = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("clip"),
    assetId: id,
    note: z.string(),
    excerpt: z.string(),
    excerptType: z.string(),
    excerptStart: z.number().int(),
    excerptEnd: z.number().int(),
  }),
  z.object({ kind: z.literal("messages"), assetIds: z.array(id).min(1).max(200), note: z.string(), startSec: sec.optional(), endSec: sec.optional() }),
  z.object({ kind: z.literal("media"), assetId: id, note: z.string(), startSec: sec, endSec: sec }),
  z.object({ kind: z.literal("media-edit"), id, note: z.string(), startSec: sec, endSec: sec }),
  z.object({ kind: z.literal("unclip"), ids: z.array(id).min(1).max(200) }),
  z.object({ kind: z.literal("mark"), sourceKey: z.string(), itemKey: z.string(), done: z.boolean(), viewpointId: id }),
  z.object({ kind: z.literal("mark-video"), assetId: id, done: z.boolean(), viewpointId: id }),
  z.object({ kind: z.literal("viewpoint"), id: id.nullable() }),
  z.object({ kind: z.literal("mentions"), on: z.boolean() }),
]);

/**
 * 読みながら・見ながらの保存 (クリップ・取り消し・観点の印・今の観点)。
 *
 * 中身は Server Action と同じ関数で、権限もその中で確かめる。画面から Server Action として呼ばないのは、
 * 保存のあとの描き直しが返るため。読む画面は前後に動くと URL だけ替わるので、描き直しが届くと、
 * Next が別の画面とみなして作り直し、読んでいた位置が飛ぶ (docs/look-back-design.md)
 */
export async function POST(request: Request) {
  const send = (body: WriteResult, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  // ほかのサイトのフォームからは送れない形だけを受ける
  if (!request.headers.get("content-type")?.startsWith("application/json")) return send({ ok: false, error: "Bad Request" }, 415);
  const session = await auth();
  if (!session?.user) return send({ ok: false, error: "ログインし直してください" }, 401);
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return send({ ok: false, error: "Bad Request" }, 400);
  const body = parsed.data;
  if (body.kind === "viewpoint") {
    await chooseViewpointAction(body.id);
    return send({ ok: true });
  }
  if (body.kind === "mentions") {
    (await cookies()).set(MENTIONS_COOKIE, body.on ? "1" : "0", { path: "/", maxAge: 31_536_000, httpOnly: true, sameSite: "lax" });
    return send({ ok: true });
  }
  if (!["admin", "member"].includes(session.user.role)) return send({ ok: false, error: "権限がありません" }, 403);
  if (body.kind === "clip" || body.kind === "media") {
    const { kind: _, ...input } = body;
    return send(await createClipAction(input));
  }
  if (body.kind === "messages") return send(await createMessageClipAction({ assetIds: body.assetIds, note: body.note, startSec: body.startSec, endSec: body.endSec }));
  if (body.kind === "media-edit") return send(await updateMediaClipAction(body.id, { note: body.note, startSec: body.startSec, endSec: body.endSec }));
  if (body.kind === "mark-video") return send(await setVideoClipProgressAction(body.assetId, body.done, body.viewpointId));
  if (body.kind === "unclip") return send(await deleteClipsAction(body.ids));
  return send(await setMaterialClipProgressAction(body.sourceKey, body.itemKey, "done", body.done, body.viewpointId));
}
