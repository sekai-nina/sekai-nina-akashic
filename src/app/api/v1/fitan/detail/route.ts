import * as z from "zod";
import { relayDetail } from "@/lib/fitan/relay";
import { DISCORD_ID, relayRoute, RUN_ID } from "@/lib/fitan/relay-http";
import { resolveAppBaseUrl } from "@/lib/mcp/format";

export const maxDuration = 60;

const Body = z.object({ discordUserId: DISCORD_ID, runId: RUN_ID });

/** 「中身を見る」。頼んだ本人だけに見せる中身を、押したときに作る */
export async function POST(request: Request) {
  return relayRoute(request, Body, async (user, { runId }) => ({ detail: await relayDetail(user, runId, resolveAppBaseUrl(request)) }));
}
