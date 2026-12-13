"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import {
  FoodCategorySchema,
  FoodNameSchema,
  SaveBlogSchema,
  rejectBlog,
  renameFood,
  restoreRejectedBlog,
  retryGivenUpBlog,
  saveReviewedBlog,
  setFoodCategory,
} from "@/lib/domain/discovery-review";
import { regenerateFoodIcon } from "@/lib/domain/discovery-icons";
import { getR2PublicUrl } from "@/lib/r2";
import { triggerSiteRebuild } from "@/lib/site/rebuild";
import { formatZodError } from "@/lib/zod-error";
import { z } from "zod";

const FoodIconNoteSchema = z.string().max(200);

const requireMember = () => requireRole(["admin", "member"]);

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** ブログの発見を丸ごと置き換えて確定する (人が確かめた印を付ける) */
export async function saveBlogAction(assetId: string, items: unknown) {
  const user = await requireMember();
  const parsed = SaveBlogSchema.safeParse(items);
  if (!parsed.success) return { ok: false as const, error: formatZodError(parsed.error) };
  try {
    await saveReviewedBlog(user.clearance, assetId, parsed.data);
    revalidatePath("/discoveries");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

export async function setFoodCategoryAction(name: string, category: string) {
  await requireMember();
  const n = FoodNameSchema.safeParse(name);
  const c = FoodCategorySchema.safeParse(category);
  if (!n.success || !c.success) return { ok: false as const, error: "名前か分類が正しくありません" };
  try {
    await setFoodCategory(n.data, c.data);
    revalidatePath("/discoveries");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 名前を変える (全部の発見で書き換え。変更先が既にあれば統合) */
export async function renameFoodAction(from: string, to: string) {
  const user = await requireMember();
  const f = FoodNameSchema.safeParse(from);
  const t = FoodNameSchema.safeParse(to);
  if (!f.success || !t.success) return { ok: false as const, error: "名前が正しくありません" };
  try {
    const changed = await renameFood(user.clearance, f.data, t.data);
    revalidatePath("/discoveries");
    return { ok: true as const, changed };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/**
 * 食べ物のアイコンを作り直す (#436)。`note` は直す指示 (次からの作り直しでも使い続ける)。15〜20 秒かかる。
 * 画面の描き直しはしない (変わるのはこの行のアイコンだけなので、返した URL を画面が使う)
 */
export async function regenerateFoodIconAction(name: string, note: string) {
  const user = await requireMember();
  const n = FoodNameSchema.safeParse(name);
  const t = FoodIconNoteSchema.safeParse(note);
  if (!n.success || !t.success) return { ok: false as const, error: "名前か指示が正しくありません" };
  try {
    const key = await regenerateFoodIcon(user.clearance, n.data, t.data);
    return { ok: true as const, url: getR2PublicUrl(key) };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** cron があきらめたブログを、もう一度 cron に試させる */
export async function retryGivenUpAction(assetId: string) {
  const user = await requireMember();
  try {
    await retryGivenUpBlog(user.clearance, assetId);
    revalidatePath("/discoveries");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** ブログの下書きを棄却する (載せる発見が無いとき)。行は残すので取り消せる */
export async function rejectBlogAction(assetId: string) {
  const user = await requireMember();
  try {
    await rejectBlog(user.clearance, assetId);
    revalidatePath("/discoveries");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 棄却を取り消す (下書きは棄却する前のまま戻る) */
export async function restoreRejectedBlogAction(assetId: string) {
  const user = await requireMember();
  try {
    await restoreRejectedBlog(user.clearance, assetId);
    revalidatePath("/discoveries");
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}

/** 公開サイトのビルドを頼む (確定した発見・分類・アイコンは、サイトのビルドで出る)。結果は待たない */
export async function rebuildSiteAction() {
  await requireMember();
  try {
    await triggerSiteRebuild();
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: errorMessage(e) };
  }
}
