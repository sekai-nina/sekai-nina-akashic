"use client";

import { useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { rebuildSiteAction } from "./actions";

/** 続けて押して同じビルドを何本も走らせないよう、頼んだあとしばらく押せなくする */
const COOLDOWN_MS = 60_000;

/** 公開サイトのビルドを頼む。確定した発見・分類・アイコンは、サイトのビルドで出る */
export function RebuildSiteButton() {
  const [pending, startTransition] = useTransition();
  const [cooling, setCooling] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending || cooling}
        onClick={() =>
          startTransition(async () => {
            const res = await rebuildSiteAction();
            if (!res.ok) {
              setMsg(`エラー: ${res.error}`);
              return;
            }
            setMsg("ビルドを頼みました。数分でサイトに出ます");
            setCooling(true);
            setTimeout(() => setCooling(false), COOLDOWN_MS);
          })
        }
        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 bg-white text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
      >
        <RefreshCw className={`h-4 w-4 ${pending ? "animate-spin" : ""}`} />
        サイトを再ビルド
      </button>
      {msg && <span className="text-xs text-slate-500" role="status">{msg}</span>}
    </span>
  );
}
