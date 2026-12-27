import { after } from "next/server";
import * as z from "zod";
import { deny, requireFitanUser } from "@/lib/fitan/http";
import { FitanBusyError } from "@/lib/fitan/ledger";
import { MAX_BODY_CHARS, MAX_SELECTED, MAX_USER_TEXT } from "@/lib/fitan/limits";
import { refreshAfter } from "@/lib/fitan/refresh";
import { ask } from "@/lib/fitan/service";
import type { StreamEvent } from "@/lib/fitan/types";

export const maxDuration = 300;

const ID = z.string().min(1).max(64);
const Body = z.object({
  threadId: ID.nullable(),
  text: z.string().trim().min(1).max(MAX_USER_TEXT),
  path: z.string().startsWith("/").max(300),
  viewing: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("assets"), ids: z.array(ID).min(1).max(MAX_SELECTED) }),
      z.object({ kind: z.literal("asset"), id: ID }),
      z.object({ kind: z.literal("dossier"), id: ID }),
      z.object({ kind: z.literal("article"), id: ID }),
      z.object({ kind: z.literal("entity"), id: ID }),
      z.object({ kind: z.literal("word"), id: ID }),
      z.object({ kind: z.literal("place"), id: ID }),
      z.object({ kind: z.literal("announcement"), id: ID }),
      z.object({ kind: z.literal("anniversary"), id: ID }),
      z.object({ kind: z.literal("meetgreet"), id: ID }),
      z.object({ kind: z.literal("live"), id: ID }),
      z.object({ kind: z.literal("song"), id: ID }),
      z.object({ kind: z.literal("repo"), id: ID }),
      z.object({ kind: z.literal("clips"), ids: z.array(ID).min(1).max(MAX_SELECTED), total: z.number().int().min(1).max(1_000).optional() }),
      z.object({ kind: z.literal("page"), path: z.string().max(300) }),
      z.object({
        kind: z.literal("studio"),
        dossierId: ID,
        articleId: ID.nullable(),
        body: z.string().max(MAX_BODY_CHARS),
        selection: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).nullable(),
        citations: z.array(z.object({ no: z.number().int().min(1).max(10_000), assetId: ID.nullable() })).max(500),
        watchNoteIds: z.array(ID).max(30).optional(),
      }),
    ])
    .nullable(),
  resumeRunId: ID.nullish(),
});

/**
 * ふぃたんに頼む。1 行 1 つの JSON (`StreamEvent`) を流す。
 * 画面が閉じても・別の画面へ移っても、サーバー側は最後まで進めて DB に残す (`after`)。
 */
export async function POST(request: Request) {
  const user = await requireFitanUser(request);
  if (user instanceof Response) return user;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return deny(400, { code: "input", error: `頼みは ${MAX_USER_TEXT} 文字までで書いてください` });

  let job: Awaited<ReturnType<typeof ask>>;
  try {
    job = await ask(user, body.data);
  } catch (e) {
    if (e instanceof FitanBusyError) return deny(e.code.startsWith("budget") ? 402 : 429, { code: e.code, error: e.message });
    throw e;
  }

  const encoder = new TextEncoder();
  const changed = new Set<string>();
  let work: Promise<void> = Promise.resolve();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const emit = (e: StreamEvent) => {
        if (e.t === "op" && e.card.status === "done") changed.add(e.card.op);
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          open = false; // 画面が閉じた。仕事は続ける
        }
      };
      work = job
        .run(emit)
        .catch((e: unknown) => console.error("[fitan] 記録に失敗", e))
        .finally(() => {
          if (!open) return;
          open = false;
          try {
            controller.close();
          } catch {
            // もう閉じている
          }
        });
    },
  });
  after(async () => {
    await work;
    if (changed.size) refreshAfter(changed);
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}
