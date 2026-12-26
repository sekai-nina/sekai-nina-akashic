import * as z from "zod";
import { deny, requireFitanUser } from "@/lib/fitan/http";
import { requestStop } from "@/lib/fitan/store";

const Body = z.object({ runId: z.string().min(1).max(64) });

/** 「やめる」。済んだ変更は残る (「元に戻す」で戻せる) */
export async function POST(request: Request) {
  const user = await requireFitanUser(request);
  if (user instanceof Response) return user;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return deny(400, { code: "input", error: "止める頼みが分かりません" });
  return Response.json({ stopping: await requestStop(user, body.data.runId) });
}
