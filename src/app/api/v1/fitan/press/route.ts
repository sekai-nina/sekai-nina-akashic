import * as z from "zod";
import { refreshAfter } from "@/lib/fitan/refresh";
import { view } from "@/lib/fitan/relay";
import { DISCORD_ID, relayRoute, RUN_ID } from "@/lib/fitan/relay-http";
import { pressRelay } from "@/lib/fitan/relay-press";
import { resolveAppBaseUrl } from "@/lib/mcp/format";

export const maxDuration = 300;

const Body = z.object({
  discordUserId: DISCORD_ID,
  runId: RUN_ID,
  action: z.enum(["run", "cancel", "renew", "undo"]),
  private: z.boolean(),
  /** 押したカードに、もう出ている文 */
  shown: z.string().max(4_000).default(""),
});

/** Discord のカードのボタンを、頼んだ本人が押したとき。すぐ戻せる操作だけ */
export async function POST(request: Request) {
  return relayRoute(request, Body, async (user, { runId, action, shown, private: dm }) => {
    const { changed, notice } = await pressRelay(user, runId, action);
    if (changed.length) refreshAfter(changed);
    return { ...(await view(user, runId, { baseUrl: resolveAppBaseUrl(request), shown, private: dm })), notice };
  });
}
