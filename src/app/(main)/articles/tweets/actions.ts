"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import {
  ArticleTweetStateError,
  cancelArticleTweet,
  requeueArticleTweet,
  updateArticleTweetText,
} from "@/lib/domain/article-tweets";

export type TweetActionState = { ok: true } | { ok: false; error: string };

/** 公開アカウントで発信するものなので、push と同じく admin だけ */
async function requireAdmin() {
  const session = await auth();
  if (!session?.user) throw new Error("Unauthorized");
  if (session.user.role !== "admin") throw new Error("Forbidden");
}

async function run(fn: () => Promise<void>): Promise<TweetActionState> {
  await requireAdmin();
  try {
    await fn();
  } catch (e) {
    if (e instanceof ArticleTweetStateError) return { ok: false, error: e.message };
    throw e;
  }
  revalidatePath("/articles/tweets");
  return { ok: true };
}

/** 文面を直す。null で型どおりに戻す */
export async function updateTweetTextAction(id: string, text: string | null): Promise<TweetActionState> {
  return run(() => updateArticleTweetText(id, text));
}

export async function cancelTweetAction(id: string): Promise<TweetActionState> {
  return run(() => cancelArticleTweet(id));
}

export async function requeueTweetAction(id: string): Promise<TweetActionState> {
  return run(() => requeueArticleTweet(id));
}
