"use server";

import { revalidatePath } from "next/cache";
import { ArticleTemplate } from "@prisma/client";
import * as z from "zod";
import { BODY_MAX_LENGTH, normalizeBody } from "@/lib/articles/edit";
import { requireRole } from "@/lib/auth/require-role";
import { invalidateDossiers } from "@/lib/cache";
import { WorkflowInputError } from "@/lib/domain/article-workflow";
import { startArticle, type StartArticleResult } from "@/lib/domain/article-start";
import { formatZodError } from "@/lib/zod-error";

const Input = z.object({
  id: z.string().regex(/^[a-z][a-z0-9]{24}$/),
  template: z.enum(ArticleTemplate),
  title: z.string().trim().min(1, "題名を入れてください").max(200),
  body: z.string().max(BODY_MAX_LENGTH).refine((b) => b.trim(), "本文が空です"),
});

/** 白紙から書いた本文で、企画と記事 (非公開) を作る */
export async function startArticleAction(raw: z.input<typeof Input>): Promise<StartArticleResult> {
  const user = await requireRole(["admin", "member"]);
  const parsed = Input.safeParse(raw);
  if (!parsed.success) return { ok: false, error: formatZodError(parsed.error) };
  try {
    const res = await startArticle(user, { ...parsed.data, body: normalizeBody(parsed.data.body) });
    if (res.ok) {
      invalidateDossiers();
      revalidatePath("/studio");
      revalidatePath("/articles");
    }
    return res;
  } catch (e) {
    if (e instanceof WorkflowInputError) return { ok: false, error: e.message };
    console.error("[studio/new]", e);
    return { ok: false, error: "保存できませんでした。本文はこの端末に残っています。もう一度「保存」を押してください" };
  }
}
