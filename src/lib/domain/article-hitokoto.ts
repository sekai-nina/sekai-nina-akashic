import { prisma } from "@/lib/db";
import { cleanHitokoto, hasHitokotoField, hitokotoError, planHitokoto } from "@/lib/articles/hitokoto";
import { auditArticle, type ArticleActor } from "./articles";

/** スナップの「ひとこと」の保存。規則は `src/lib/articles/hitokoto.ts` (純粋関数) */
const HITOKOTO_SELECT = { type: true, title: true, body: true, hitokoto: true, hitokotoBodyHash: true, needsReview: true, updatedAt: true } as const;

export type SaveHitokotoResult =
  | { ok: true; changed: boolean; updatedAt: Date }
  | { ok: false; reason: "not_found" | "conflict" | "not_snap" }
  | { ok: false; reason: "invalid"; error: string };

/**
 * ひとことを保存する。null = まだ書いていないに戻す / "" = なし。
 *
 * `confirmed` は、人がいまの本文を見て書いた (または確かめた) とき。ただし「AI 書きたて (未確認)」の記事では、
 * 「確認済みにする」を押すまで未確認のまま残す。サイトに送る中身が変わるときだけ dirty / editedAt を立てる
 * (`articleUpdatedAt` は触らないので、更新マークは出ない)
 */
export async function saveHitokoto(
  shortId: string,
  expectedUpdatedAt: Date | null,
  next: { value: string | null; confirmed: boolean },
  actor: ArticleActor,
): Promise<SaveHitokotoResult> {
  const value = next.value === null ? null : cleanHitokoto(next.value);
  const error = value === null ? null : hitokotoError(value);
  if (error) return { ok: false, reason: "invalid", error };
  const a = await prisma.article.findUnique({ where: { shortId }, select: HITOKOTO_SELECT });
  if (!a) return { ok: false, reason: "not_found" };
  if (expectedUpdatedAt && a.updatedAt.getTime() !== expectedUpdatedAt.getTime()) return { ok: false, reason: "conflict" };
  if (!hasHitokotoField(a.type)) return { ok: false, reason: "not_snap" };
  const plan = planHitokoto(a, { value, confirm: next.confirmed && !a.needsReview });
  if (!plan.changed) return { ok: true, changed: false, updatedAt: a.updatedAt };
  const now = new Date();
  const { count } = await prisma.article.updateMany({
    where: { shortId, updatedAt: a.updatedAt },
    data: { ...plan.data, updatedAt: now, ...(plan.outputChanged ? { dirty: true, editedAt: now } : {}) },
  });
  if (!count) return { ok: false, reason: "conflict" };
  await auditArticle(actor, {
    action: "article.hitokoto",
    targetType: "Article",
    targetId: shortId,
    metadata: { before: a.hitokoto, after: value, confirmed: plan.data.hitokotoBodyHash !== null },
  });
  return { ok: true, changed: true, updatedAt: now };
}
