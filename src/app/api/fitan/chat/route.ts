import { after } from "next/server";
import * as z from "zod";
import { invalidateDossiers } from "@/lib/cache";
import { RUN_DEADLINE_MS } from "@/lib/fitan/config";
import { deny, requireFitanUser } from "@/lib/fitan/http";
import { FitanBusyError } from "@/lib/fitan/ledger";
import { MAX_BODY_CHARS, MAX_SELECTED, MAX_USER_TEXT } from "@/lib/fitan/limits";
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
      z.object({ kind: z.literal("page"), path: z.string().max(300) }),
      z.object({
        kind: z.literal("studio"),
        dossierId: ID,
        articleId: ID.nullable(),
        body: z.string().max(MAX_BODY_CHARS),
        selection: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).nullable(),
        citations: z.array(z.object({ no: z.number().int().min(1).max(10_000), assetId: ID.nullable() })).max(500),
      }),
    ])
    .nullable(),
  resumeRunId: ID.nullish(),
  lightModel: z.boolean().optional(),
  deadlineMs: z.number().int().min(1_000).max(RUN_DEADLINE_MS).optional(),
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
  let changed = false;
  let work: Promise<void> = Promise.resolve();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const emit = (e: StreamEvent) => {
        if (e.t === "op") changed = true;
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
    if (changed) invalidateDossiers();
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}
