"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import { QuoteInputError, setQuoteSelections } from "@/lib/domain/blog-quotes";
import type { TextRange } from "@/lib/quotes/featured-passages";

const requireMember = () => requireRole(["admin", "member"]);

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

function fail(e: unknown): { ok: false; error: string } {
  // 想定内の入力エラーだけ文言を返す。それ以外は中身を画面に出さない
  if (e instanceof QuoteInputError) return { ok: false, error: e.message };
  console.error(e);
  return { ok: false, error: "失敗しました" };
}

/** 画面から来た範囲。形がおかしければ null */
function parseRanges(value: unknown): TextRange[] | null {
  if (!Array.isArray(value) || value.length > 200) return null;
  const out: TextRange[] = [];
  for (const v of value as Partial<TextRange>[]) {
    if (!Number.isInteger(v?.start) || !Number.isInteger(v?.end) || v.start! < 0 || v.end! <= v.start!) return null;
    out.push({ start: v.start!, end: v.end! });
  }
  return out;
}

/** 引用 1 つの「名言集に載せる所」を置き換える。`before` は画面に出していた今の選択 (ほかの画面での変更に気付くため) */
export async function setQuoteSelectionsAction(
  shortId: string,
  index: number,
  next: TextRange[],
  before: TextRange[],
  text: string
): Promise<Result> {
  const user = await requireMember();
  const to = parseRanges(next);
  const from = parseRanges(before);
  if (!Number.isInteger(index) || index < 0 || typeof text !== "string" || !to || !from) {
    return { ok: false, error: "選んだ範囲を読み取れませんでした" };
  }
  try {
    await setQuoteSelections(user, String(shortId), index, to, { text, selections: from });
    return { ok: true };
  } catch (e) {
    return fail(e);
  } finally {
    // 失敗したときも、画面に今の本文を出し直す
    revalidatePath("/quotes", "layout");
    revalidatePath("/progress/blog");
    revalidatePath(`/articles/${shortId}`);
  }
}
