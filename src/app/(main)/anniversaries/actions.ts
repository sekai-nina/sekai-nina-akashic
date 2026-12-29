"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ClearanceLevel } from "@prisma/client";
import { requireRole } from "@/lib/auth/require-role";
import { isOnSiteLevel, siteChangeBetween, type SiteChange } from "@/lib/site/change";
import { invalidateAnniversaries } from "@/lib/cache";
import {
  createAnniversary,
  deleteAnniversary,
  updateAnniversary,
  type AnniversaryInput,
} from "@/lib/domain/anniversaries";

const requireMember = () => requireRole(["admin", "member"]);

/** フォームに返す状態。成功時は redirect するので値は返らない */
export type AnniversaryFormState = { error: string } | null;

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function readInput(formData: FormData): AnniversaryInput {
  const str = (k: string) => ((formData.get(k) as string | null) ?? "").trim();
  return {
    date: str("date"),
    title: str("title"),
    description: str("description"),
    assetId: str("assetId") || null,
    sourceUrl: str("sourceUrl") || null,
    articleId: str("articleId") || null,
    classification: (str("classification") as ClearanceLevel) || undefined,
  };
}

function revalidate(id?: string) {
  invalidateAnniversaries();
  revalidatePath("/anniversaries");
  if (id) revalidatePath(`/anniversaries/${id}`);
}

/** 移った先で再ビルドの案内を出す印 (`SavedRebuildPanel` が読む) */
const withSite = (path: string, change: SiteChange | null) => (change ? `${path}?site=${change}` : path);
const onSiteAfter = (input: AnniversaryInput) => isOnSiteLevel(input.classification ?? "internal");

/** 登録。成功したら詳細へ。失敗はフォームに戻して表示する (useActionState) */
export async function createAnniversaryAction(
  _prev: AnniversaryFormState,
  formData: FormData
): Promise<AnniversaryFormState> {
  const user = await requireMember();
  const input = readInput(formData);
  let id: string;
  try {
    const row = await createAnniversary(input, user.clearance, user.id);
    id = row.id;
    if (input.assetId) revalidatePath(`/assets/${input.assetId}`);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidate(id);
  redirect(withSite(`/anniversaries/${id}`, siteChangeBetween(false, onSiteAfter(input))));
}

/** `wasOnSite` は保存前にサイトに出る公開範囲だったか (案内の文だけに使う) */
export async function updateAnniversaryAction(
  id: string,
  wasOnSite: boolean,
  _prev: AnniversaryFormState,
  formData: FormData
): Promise<AnniversaryFormState> {
  const user = await requireMember();
  const input = readInput(formData);
  try {
    await updateAnniversary(id, input, user.clearance, user.id);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidate(id);
  redirect(withSite(`/anniversaries/${id}`, siteChangeBetween(wasOnSite, onSiteAfter(input))));
}

export async function deleteAnniversaryAction(id: string, wasOnSite: boolean) {
  const user = await requireMember();
  await deleteAnniversary(id, user.clearance, user.id);
  revalidate(id);
  redirect(withSite("/anniversaries", siteChangeBetween(wasOnSite, false)));
}
