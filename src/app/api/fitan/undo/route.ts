import * as z from "zod";
import { deny, requireFitanUser } from "@/lib/fitan/http";
import { refreshAfter } from "@/lib/fitan/refresh";
import { undoOperation } from "@/lib/fitan/store";
import { OpError } from "@/lib/ops/define";

const Body = z.object({ operationId: z.string().min(1).max(64) });

/** 「元に戻す」。人が押したときだけ。ふぃたんの道具には無い */
export async function POST(request: Request) {
  const user = await requireFitanUser(request);
  if (user instanceof Response) return user;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return deny(400, { code: "input", error: "戻す変更が分かりません" });
  try {
    const card = await undoOperation(user, body.data.operationId);
    refreshAfter([card.op]);
    return Response.json({ card });
  } catch (e) {
    if (e instanceof OpError) return deny(409, { code: "input", error: e.message });
    throw e;
  }
}
