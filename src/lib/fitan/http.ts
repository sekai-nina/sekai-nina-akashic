import { auth } from "@/lib/auth";
import { canUseFitan, isFitanEnabled, type FitanUser } from "./config";
import type { StartError } from "./types";

export function deny(status: number, error: StartError): Response {
  return Response.json(error, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * ペーンの API の入口。ログイン (MFA は middleware) と、使える人かを毎回確かめる。
 * 変更する入口は、よそのサイトから送られた頼みを断る (Origin が自分のホストと同じときだけ)。
 */
export async function requireFitanUser(request: Request): Promise<FitanUser | Response> {
  if (request.method !== "GET") {
    const origin = request.headers.get("origin");
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    let same = false;
    try {
      same = !!origin && !!host && new URL(origin).host === host;
    } catch {
      // 壊れた Origin は断る
    }
    if (!same) return deny(403, { code: "forbidden", error: "この画面からは頼めません" });
  }
  const session = await auth();
  if (!session?.user) return deny(401, { code: "forbidden", error: "ログインし直してください" });
  if (!canUseFitan(session.user)) return deny(403, { code: "forbidden", error: "まだ使えません" });
  if (!isFitanEnabled()) return deny(503, { code: "off", error: "いまは止めています" });
  return { id: session.user.id, role: session.user.role, clearance: session.user.clearance };
}
