"use client";

import { useTransition } from "react";
import { setCandidateStatusAction } from "./actions";

/** 外した候補を候補に戻す */
export function RestoreButton({ id }: { id: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => startTransition(async () => void (await setCandidateStatusAction(id, "pending")))}
      className="rounded-full border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
    >
      候補に戻す
    </button>
  );
}
