"use client";

import { useState, useTransition } from "react";
import { restoreRejectedBlogAction } from "./actions";

/** 棄却したブログの下書きを元に戻す */
export function RestoreButton({ assetId }: { assetId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const res = await restoreRejectedBlogAction(assetId);
            setError(res.ok ? null : res.error);
          })
        }
        className="px-2 py-1 rounded-full border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
      >
        {pending ? "戻しています…" : "棄却を取り消す"}
      </button>
      {error && <span className="text-xs text-rose-600">エラー: {error}</span>}
    </span>
  );
}
