"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { tweetWeight, TWEET_MAX_WEIGHT } from "@/lib/article-tweets/compose";
import type { ListedTweetStatus } from "@/lib/domain/article-tweets";
import { cancelTweetAction, requeueTweetAction, updateTweetTextAction, type TweetActionState } from "./actions";

/**
 * 告知 1 件の操作 (#463)。投稿待ち・止まったものは文面を直せて取り消せる。止まった・取り消しは戻せる。
 * Server Action が `revalidatePath` するので、ここでは router.refresh() しない
 */
export function TweetRowActions({
  id,
  status,
  text,
  customized,
}: {
  id: string;
  status: ListedTweetStatus;
  text: string;
  /** 人が文面を直している (null でない) */
  customized: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const act = (fn: () => Promise<TweetActionState>, after?: () => void) =>
    startTransition(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.error);
      else after?.();
    });

  const editable = status === "queued" || status === "failed";
  const weight = tweetWeight(draft);

  if (editing) {
    return (
      <div className="mt-2 space-y-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={4}
          className="w-full border border-slate-300 rounded-md px-3 py-2 text-sm"
        />
        <div className="flex items-center gap-2 text-sm">
          <span className={weight > TWEET_MAX_WEIGHT ? "text-red-600" : "text-slate-400"}>
            {weight} / {TWEET_MAX_WEIGHT}
          </span>
          <button
            type="button"
            disabled={pending}
            onClick={() => act(() => updateTweetTextAction(id, draft), () => setEditing(false))}
            className="ml-auto px-3 py-1 rounded-full bg-slate-900 text-white disabled:opacity-50"
          >
            {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : "保存"}
          </button>
          <button type="button" disabled={pending} onClick={() => setEditing(false)} className="px-3 py-1 text-slate-600">
            やめる
          </button>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    );
  }

  return (
    <div className="mt-2 flex items-center gap-3 text-sm">
      {editable && (
        <button type="button" disabled={pending} onClick={() => { setDraft(text); setEditing(true); }} className="text-blue-700 hover:underline">
          文面を直す
        </button>
      )}
      {editable && customized && (
        <button type="button" disabled={pending} onClick={() => act(() => updateTweetTextAction(id, null))} className="text-slate-600 hover:underline">
          型どおりに戻す
        </button>
      )}
      {editable && (
        <button type="button" disabled={pending} onClick={() => act(() => cancelTweetAction(id))} className="text-red-700 hover:underline">
          取り消す
        </button>
      )}
      {(status === "failed" || status === "canceled") && (
        <button type="button" disabled={pending} onClick={() => act(() => requeueTweetAction(id))} className="text-blue-700 hover:underline">
          もう一度
        </button>
      )}
      {pending && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
      {error && <span className="text-red-600">{error}</span>}
    </div>
  );
}
