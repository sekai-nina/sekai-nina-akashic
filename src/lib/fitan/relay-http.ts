import * as z from "zod";
import { requireApiAuth } from "@/lib/api-auth";
import { OpError } from "@/lib/ops/define";
import { isFitanEnabled, type FitanUser } from "./config";
import { deny } from "./http";
import { FitanBusyError } from "./ledger";
import { relayUser } from "./relay";
import { RELAY_PERMISSION } from "./relay-rules";

export const DISCORD_ID = z.string().regex(/^\d{5,25}$/);
export const RUN_ID = z.string().regex(/^dcr-[0-9a-f]{32}$/);

/**
 * 中継の入口に共通の確かめ。専用の鍵 (`fitan_relay`) と、発言した人・押した人の 2 つを毎回見る。
 * 鍵の持ち主の権限では動かさない
 */
export async function relayRoute<T extends z.ZodType<{ discordUserId: string }>>(
  request: Request, schema: T, handle: (user: FitanUser, body: z.output<T>) => Promise<object>,
): Promise<Response> {
  const key = await requireApiAuth(request, RELAY_PERMISSION);
  if (key instanceof Response) return key;
  if (!isFitanEnabled()) return deny(503, { code: "off", error: "いまは止めています" });
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return deny(400, { code: "input", error: "頼みを読めませんでした。長すぎるときは分けてください" });
  const user = await relayUser(body.data.discordUserId);
  if (!user) return deny(403, { code: "forbidden", error: "Akashic を動かせるのは管理者だけです" });
  try {
    return Response.json(await handle(user, body.data), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof OpError) return deny(409, { code: "input", error: e.message });
    if (e instanceof FitanBusyError) return deny(e.code.startsWith("budget") ? 402 : 429, { code: e.code, error: e.code === "busy" ? "前の頼みがまだ終わっていません。終わってからもう一度頼んでください" : e.message });
    console.error("[fitan] 中継に失敗", e instanceof Error ? e.message : e);
    return deny(500, { code: "input", error: "うまくいきませんでした" });
  }
}
