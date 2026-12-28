import * as z from "zod";
import { refreshAfter } from "@/lib/fitan/refresh";
import { DISCORD_ID, relayRoute, RUN_ID } from "@/lib/fitan/relay-http";
import { decide, stop } from "@/lib/fitan/remote";
import { PUBLISH_PERMISSION } from "@/lib/fitan/remote-rules";
import { resolveAppBaseUrl } from "@/lib/mcp/format";

/** push は GitHub を読んで・書いて・読み直す */
export const maxDuration = 300;

const at = { discordUserId: DISCORD_ID, runId: RUN_ID, private: z.boolean(), shown: z.string().max(4_000).default("") };
const Body = z.discriminatedUnion("step", [
  z.object({ ...at, step: z.enum(["show", "arm", "cancel", "hide"]) }),
  z.object({ ...at, step: z.literal("run"), token: z.string().regex(/^[0-9a-f]{32}$/), code: z.string().regex(/^\d{6}$/).optional() }),
  z.object({ discordUserId: DISCORD_ID, step: z.literal("stop") }),
]);

/**
 * Discord から、中身を見て公開・削除を押す。**公開・削除用の鍵 (`fitan_publish`) の持ち主本人だけ** (docs/api.md)。
 * 6 桁の番号は、確かめるだけで、記録にもログにも残さない
 */
export async function POST(request: Request) {
  return relayRoute(
    request, Body,
    async (user, body) => {
      if (body.step === "stop") return stop(user);
      const { reply, changed } = await decide(user, body, { baseUrl: resolveAppBaseUrl(request), shown: body.shown, private: body.private });
      if (changed.length) refreshAfter(changed);
      return reply;
    },
    { permission: PUBLISH_PERMISSION, holder: true },
  );
}
