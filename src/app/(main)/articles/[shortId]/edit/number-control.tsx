"use client";

import { ARTICLE_SOURCE_STATUS_LABELS, cn } from "@/lib/utils";

/**
 * 未反映の出典に番号を付ける / 取り消す。番号を付けると保存で反映済み (= 次の push で公開) になる。
 * 出典の一覧と、横に出した出典の中身の両方で使う
 */
export function NumberControl({
  sourceNo,
  inBody,
  onNumber,
  onUnnumber,
  disabled,
  className,
}: {
  /** 付けた番号。まだなら null */
  sourceNo: number | null;
  inBody: (n: number) => boolean;
  onNumber: () => void;
  onUnnumber: () => void;
  disabled?: boolean;
  className?: string;
}) {
  if (sourceNo == null) {
    return (
      <div className={cn("mt-1 ml-8 flex flex-wrap items-center gap-1.5", className)}>
        <button
          type="button"
          disabled={disabled}
          onClick={onNumber}
          className="inline-flex items-center min-h-8 px-2.5 rounded-full border border-emerald-200 text-xs text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
        >
          番号を付ける
        </button>
        <span className="text-[0.72rem] text-slate-400">本文の ^[n] とつなぐには番号が要ります</span>
      </div>
    );
  }
  return (
    <div className={cn("mt-1 ml-8 flex flex-wrap items-center gap-1.5 text-[0.72rem]", className)}>
      <span className="text-emerald-800">
        [{sourceNo}] を付けます。保存で{ARTICLE_SOURCE_STATUS_LABELS.applied}になり、次の push で公開されます
        {!inBody(sourceNo) && <span className="text-amber-700">（本文に ^[{sourceNo}] がありません）</span>}
      </span>
      <button
        type="button"
        disabled={disabled}
        onClick={onUnnumber}
        className="inline-flex items-center min-h-8 px-2 rounded-full text-slate-500 hover:bg-slate-100 disabled:opacity-50"
      >
        取り消す
      </button>
    </div>
  );
}
