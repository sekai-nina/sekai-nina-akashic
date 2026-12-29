"use client";

import { useEffect, useRef, useState } from "react";
import type { SiteChange } from "@/lib/site/change";
import { RebuildSiteButton } from "./rebuild-site-button";

/**
 * 「サイトを再ビルド」と、その案内。保存しただけではサイトに出ないもの (辞典・記念日・ミーグリ・聖地) の画面に置く。
 * `change` があれば (保存した直後) 目立たせ、無ければ `what` (サイトに出る項目) が保存だけでは出ないことを小さく添える。
 * ボタンを出してよい人 (admin / member) にだけ描く
 */
export function RebuildPanel({
  change,
  onRequested,
  what,
  unit = "件",
  children,
}: {
  change: SiteChange | null;
  onRequested: () => void;
  what?: string;
  unit?: "件" | "語";
  children?: React.ReactNode;
}) {
  const once = `(約 6 分)。何${unit}か直してから最後に 1 回でよい`;
  return (
    <div className={`flex flex-wrap items-center gap-2 rounded-lg ${change ? "border border-amber-200 bg-amber-50 px-3 py-2" : ""}`}>
      {change ? (
        <p role="status" className="w-full text-sm text-amber-900">
          {change === "show" ? "サイトに載せるには再ビルド" : "サイトから消すには再ビルド"} {once}
        </p>
      ) : (
        what && (
          <p className="min-w-0 flex-1 basis-60 text-xs text-slate-500">
            {what}は、保存しただけではサイトに出ません。サイトを再ビルドすると載ります {once}
          </p>
        )
      )}
      <RebuildSiteButton onRequested={onRequested} />
      {children}
    </div>
  );
}

/** 保存すると画面を移る所 (サーバーのフォーム) 用。`saved` は `?site=` から。続けて保存したら `key` を変えて出し直す */
export function SavedRebuildPanel({ saved, what }: { saved: SiteChange | null; what?: string }) {
  const [change, setChange] = useState(saved);
  const ref = useRef<HTMLDivElement>(null);
  // 続けて保存すると移り先が同じ URL になり、画面が上に戻らない。案内が見える所まで動かす
  useEffect(() => {
    if (saved) ref.current?.scrollIntoView({ block: "center" });
  }, [saved]);
  return (
    <div ref={ref}>
      <RebuildPanel change={change} onRequested={() => setChange(null)} what={what} />
    </div>
  );
}
