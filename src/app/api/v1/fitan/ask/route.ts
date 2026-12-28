import { after } from "next/server";
import * as z from "zod";
import { MAX_USER_TEXT } from "@/lib/fitan/limits";
import { refreshAfter } from "@/lib/fitan/refresh";
import { relayAsk } from "@/lib/fitan/relay";
import { isDiscordPhoto, MAX_PHOTOS } from "@/lib/fitan/relay-photos";
import { DISCORD_ID, relayRoute, RUN_ID } from "@/lib/fitan/relay-http";
import { resolveAppBaseUrl } from "@/lib/mcp/format";

export const maxDuration = 300;

const Body = z
  .object({
    discordUserId: DISCORD_ID,
    messageId: DISCORD_ID,
    place: DISCORD_ID,
    private: z.boolean(),
    text: z.string().trim().min(1).max(MAX_USER_TEXT).optional(),
    choice: z.object({ runId: RUN_ID, index: z.number().int().min(0).max(20) }).optional(),
    replyTo: RUN_ID.optional(),
    /** 公開・削除のボタンを受けられる (公開・削除用の鍵を持っている) */
    decide: z.boolean().default(false),
    context: z.array(z.object({ who: z.enum(["requester", "member", "fitan"]), text: z.string().max(500) })).max(12).default([]),
    /** 頼みの発言か、その返信先に付いていた写真。Discord の URL だけを受ける */
    photos: z.array(z.string().max(2_000).refine(isDiscordPhoto, "Discord の写真の URL だけです")).max(MAX_PHOTOS).default([]),
  })
  .refine((b) => !b.text !== !b.choice, "text か choice のどちらか 1 つ");

/** Discord のふぃたんから頼む。返すのは、その場所に出してよいカードだけ (docs/api.md) */
export async function POST(request: Request) {
  return relayRoute(request, Body, async (user, body) => {
    const job = relayAsk(user, body, resolveAppBaseUrl(request));
    // Discord 側との通信が切れても、最後まで進めて記録に残す
    after(async () => {
      const done = await job.catch(() => null);
      if (done?.changed.length) refreshAfter(done.changed);
    });
    return (await job).reply;
  });
}
