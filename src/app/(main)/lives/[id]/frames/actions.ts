"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { mergeOutfit, removeFrameRef, setFrameRefs, setFrameRejected, splitOutfit } from "@/lib/domain/live-frames";
import { getLive } from "@/lib/domain/lives";
import type { ActingUser } from "@/lib/domain/article-workflow";
import { formatZodError } from "@/lib/zod-error";

/** ライブ映像の衣装のコマを選ぶ画面の操作 (docs/live-frames.md)。どれも画面の中の印を変えるだけで、AI は呼ばない */
type Result = { ok: true } | { ok: false; error: string };

const id = z.string().min(1).max(100);

async function run(liveId: string, work: (user: ActingUser) => Promise<unknown>): Promise<Result> {
  const user = await requireRole(["admin", "member"]);
  try {
    const live = await getLive(user, id.parse(liveId));
    if (!live) throw new Error("見つかりません");
    await work(user);
    revalidatePath(`/lives/${live.id}`, "layout");
    revalidatePath(`/studio/${live.dossierId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: formatZodError(e) };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 「参照に入れる」。渡した組み合わせに置き換える (衣装を渡すと、その衣装の分だけ) */
export async function setFrameRefsAction(liveId: string, frameIds: string[], outfitId?: string): Promise<Result> {
  return run(liveId, (user) => setFrameRefs(user, liveId, z.array(id).max(100).parse(frameIds), id.optional().parse(outfitId)));
}

export async function removeFrameRefAction(liveId: string, frameId: string): Promise<Result> {
  return run(liveId, (user) => removeFrameRef(user, liveId, id.parse(frameId)));
}

/** 「違う人・使えない」と、その取り消し */
export async function rejectFrameAction(liveId: string, frameId: string, rejected: boolean): Promise<Result> {
  return run(liveId, (user) => setFrameRejected(user, liveId, id.parse(frameId), z.boolean().parse(rejected)));
}

export async function mergeOutfitAction(liveId: string, outfit: number): Promise<Result> {
  return run(liveId, (user) => mergeOutfit(user, liveId, z.number().int().parse(outfit)));
}

export async function splitOutfitAction(liveId: string, frameId: string): Promise<Result> {
  return run(liveId, (user) => splitOutfit(user, liveId, id.parse(frameId)));
}
