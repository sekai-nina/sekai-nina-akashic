"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import type { ActingUser } from "@/lib/domain/article-workflow";
import {
  addOutfit,
  deleteOutfit,
  generateOutfitSketch,
  moveOutfit,
  saveOutfitSongs,
  selectOutfitSketch,
  startOutfits,
  uncheckOutfitSongs,
  updateOutfit,
} from "@/lib/domain/live-outfits";
import { getLive, type LiveDetail } from "@/lib/domain/lives";
import { MAX_OUTFIT_SONGS } from "@/lib/live/outfits";
import { GenerateLiveSketchSchema } from "@/lib/meetgreet/api";
import { formatZodError } from "@/lib/zod-error";

/** ライブの衣装ごとの絵と曲 (docs/live-outfits.md)。AI を呼ぶのは generateOutfitSketchAction だけ */
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const id = z.string().min(1).max(100);

async function run<T extends object>(liveId: string, work: (user: ActingUser, live: LiveDetail) => Promise<T | void>): Promise<Result<T>> {
  const user = await requireRole(["admin", "member"]);
  try {
    const live = await getLive(user, id.parse(liveId));
    if (!live) throw new Error("見つかりません");
    const out = await work(user, live);
    revalidatePath(`/lives/${live.id}`, "layout");
    revalidatePath(`/studio/${live.dossierId}`);
    return { ok: true, ...(out ?? ({} as T)) };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: formatZodError(e) };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** コマの分け方から衣装の一覧を作り、曲の下書きを入れる */
export async function startOutfitsAction(liveId: string) {
  return run(liveId, async (user) => void (await startOutfits(user, liveId)));
}

export async function addOutfitAction(liveId: string) {
  return run(liveId, async (user) => ({ outfitId: await addOutfit(user, liveId) }));
}

export async function updateOutfitAction(liveId: string, outfitId: string, input: { name?: string; note?: string; hidePicture?: boolean; scene?: string; extraSketchPrompt?: string }) {
  return run(liveId, (user) =>
    updateOutfit(user, liveId, id.parse(outfitId), z.object({ name: z.string().max(200), note: z.string().max(500), hidePicture: z.boolean(), scene: z.string().max(200), extraSketchPrompt: z.string().max(10_000) }).partial().strict().parse(input))
  );
}

export async function moveOutfitAction(liveId: string, outfitId: string, by: -1 | 1) {
  return run(liveId, (user) => moveOutfit(user, liveId, id.parse(outfitId), z.union([z.literal(-1), z.literal(1)]).parse(by)));
}

export async function deleteOutfitAction(liveId: string, outfitId: string) {
  return run(liveId, (user) => deleteOutfit(user, liveId, id.parse(outfitId)));
}

const SongsSchema = z
  .object({
    songs: z
      .array(z.object({ outfitId: id.nullable(), date: z.string().max(20), label: z.string().max(200), title: z.string().max(500), unsure: z.boolean() }).strict())
      .max(MAX_OUTFIT_SONGS),
    seen: z.string().max(300_000),
    check: id.nullable().optional(),
  })
  .strict();

export async function saveOutfitSongsAction(liveId: string, input: z.input<typeof SongsSchema>) {
  return run(liveId, (user) => saveOutfitSongs(user, liveId, SongsSchema.parse(input)));
}

export async function uncheckOutfitSongsAction(liveId: string, outfitId: string) {
  return run(liveId, (user) => uncheckOutfitSongs(user, liveId, id.parse(outfitId)));
}

export async function generateOutfitSketchAction(
  liveId: string,
  outfitId: string,
  options: { assetIds: string[]; refKeys?: string[]; frameIds?: string[]; revisionOf?: string; revisionNote?: string }
) {
  return run(liveId, async (user, live) => {
    const { candidates } = await generateOutfitSketch(user, live, id.parse(outfitId), GenerateLiveSketchSchema.parse(options));
    return { candidates };
  });
}

export async function selectOutfitSketchAction(liveId: string, outfitId: string, key: string) {
  return run(liveId, (user, live) => selectOutfitSketch(user, live, id.parse(outfitId), z.string().max(500).parse(key)));
}
