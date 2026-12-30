"use server";

import { requireRole } from "@/lib/auth/require-role";
import { listImageChoices, placeAssetImage, type ImageChoice } from "@/lib/domain/article-images";
import { WorkflowInputError } from "@/lib/domain/article-workflow";
import type { ImageResult } from "./image-cards";

const ID = /^[\w-]{1,64}$/;

/** 「素材から」に並べる画像 */
export async function imageChoicesAction(dossierId: string | null, q: string, page = 1): Promise<{ items: ImageChoice[]; hasMore: boolean }> {
  const user = await requireRole(["admin", "member"]);
  return listImageChoices(user, {
    dossierId: typeof dossierId === "string" && ID.test(dossierId) ? dossierId : null,
    q: typeof q === "string" ? q.trim().slice(0, 200) : "",
    page: Number.isInteger(page) && page > 0 && page <= 50 ? page : 1,
  });
}

/** 素材の画像の写しを、記事用の置き場に置く。入れてよい素材かは、サーバーで確かめる */
export async function placeAssetImageAction(assetId: string): Promise<ImageResult> {
  const user = await requireRole(["admin", "member"]);
  if (typeof assetId !== "string" || !ID.test(assetId)) return { ok: false, error: "素材が見つかりません" };
  try {
    return { ok: true, ...(await placeAssetImage(user, assetId)) };
  } catch (e) {
    if (e instanceof WorkflowInputError) return { ok: false, error: e.message };
    throw e;
  }
}
