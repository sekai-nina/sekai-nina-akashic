import { z } from "zod";
import { createClipAction, deleteClipsAction } from "@/app/(main)/clips/actions";
import { chooseViewpointAction } from "@/app/(main)/look-back/viewpoint-actions";
import { setMaterialClipProgressAction } from "@/app/(main)/progress/material-actions";
import { auth } from "@/lib/auth";
import type { WriteResult } from "@/lib/look-back/write";

const id = z.string().min(1).max(64);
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
  z.object({ kind: z.literal("unclip"), id }),
  z.object({ kind: z.literal("mark"), sourceKey: z.string(), itemKey: z.string(), done: z.boolean(), viewpointId: id }),
  z.object({ kind: z.literal("viewpoint"), id: id.nullable() }),
]);

/**
 * 読みながらの保存 (クリップ・取り消し・観点の印・今の観点)。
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
  if (!["admin", "member"].includes(session.user.role)) return send({ ok: false, error: "権限がありません" }, 403);
  if (body.kind === "clip") {
    const { kind: _, ...input } = body;
    return send(await createClipAction(input));
  }
  if (body.kind === "unclip") return send(await deleteClipsAction([body.id]));
  return send(await setMaterialClipProgressAction(body.sourceKey, body.itemKey, "done", body.done, body.viewpointId));
}
