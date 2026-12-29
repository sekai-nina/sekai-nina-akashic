"use client";

import { useOptimistic, useTransition } from "react";
import { updateAssetStatus } from "@/lib/actions";
import { ASSET_STATUS_LABELS } from "@/lib/utils";

const STATUS_WORKFLOW = [
  { from: "inbox", to: "triaging" as const, label: "整理中へ" },
  { from: "triaging", to: "organized" as const, label: "整理済みへ" },
  { from: "triaging", to: "inbox" as const, label: "Inboxに戻す" },
  { from: "organized", to: "archived" as const, label: "アーカイブ" },
  { from: "organized", to: "triaging" as const, label: "整理中に戻す" },
  { from: "archived", to: "organized" as const, label: "整理済みに戻す" },
];


export function StatusWorkflow({ assetId, initialStatus }: { assetId: string; initialStatus: string }) {
  const [optimisticStatus, setOptimisticStatus] = useOptimistic(initialStatus);
  const [, startTransition] = useTransition();

  const transitions = STATUS_WORKFLOW.filter((t) => t.from === optimisticStatus);

  function handleChange(to: "inbox" | "triaging" | "organized" | "archived") {
    startTransition(async () => {
      setOptimisticStatus(to);
      await updateAssetStatus(assetId, to);
    });
  }

  return (
    <div className="side-sec">
      <div className="mb-2 flex items-baseline gap-3">
        <h2 className="label !mb-0">ステータス</h2>
        <span className="text-sm font-semibold">
          {ASSET_STATUS_LABELS[optimisticStatus] ?? optimisticStatus}
        </span>
      </div>
      {transitions.length > 0 && (
        <div className="flex gap-2 flex-wrap">
          {transitions.map((t) => (
            <button
              key={t.to}
              type="button"
              onClick={() => handleChange(t.to)}
              className="chip"
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
