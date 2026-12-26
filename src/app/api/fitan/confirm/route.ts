import * as z from "zod";
import { cancelConfirm, followConfirm, pressConfirm, renewConfirm } from "@/lib/fitan/confirm";
import { deny, requireFitanUser } from "@/lib/fitan/http";
import { refreshAfter } from "@/lib/fitan/refresh";
import { OpError } from "@/lib/ops/define";

/** push は GitHub を読んで・書いて・読み直し、文字起こし・OCR は 1 件に 2 分ほどかかることがある */
export const maxDuration = 300;

const Body = z.object({ operationId: z.string().min(1).max(64), action: z.enum(["run", "cancel", "renew", "follow"]), allowed: z.array(z.string().min(1).max(20)).max(50).default([]) });
const ACTIONS = { run: pressConfirm, cancel: cancelConfirm, renew: renewConfirm, follow: followConfirm };

/**
 * 確認カードのボタン。**人がペーンで押したときだけ** (ログイン・admin・同じサイトからの POST)。
 * 実行するのは `run` だけで、受け取るのはカードの番号と、カードで見せた記事のうち
 * 「それでも出す」を選んだもの (`allowed`) だけ。何をするかは、サーバーに残したカードで決まる。
 */
export async function POST(request: Request) {
  const user = await requireFitanUser(request);
  if (user instanceof Response) return user;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return deny(400, { code: "input", error: "どの確認か分かりません" });
  try {
    const { op, ...card } = await ACTIONS[body.data.action](user, body.data.operationId, body.data.allowed);
    if (body.data.action === "run") refreshAfter([op]);
    return Response.json({ card }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof OpError) return deny(409, { code: "input", error: e.message });
    throw e;
  }
}
