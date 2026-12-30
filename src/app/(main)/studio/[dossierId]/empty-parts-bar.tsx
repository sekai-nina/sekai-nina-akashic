"use client";

import { useEffect, useRef } from "react";
import type { EmptyPart } from "@/lib/article-workflow/shape-guide";

const BUTTON = "min-h-9 rounded-full px-3 font-semibold";

/** 保存の前に、中身の無い見出し・記号だけの行があることを知らせる */
export function EmptyPartsBar({ parts, onDrop, onKeep, onCancel }: { parts: EmptyPart[]; onDrop(): void; onKeep(): void; onCancel(): void }) {
  const box = useRef<HTMLDivElement>(null);
  // 本文の下のボタンから保存したときも見えるようにする
  // 新しい Chrome の scrollIntoView は Promise を返す。そのまま返すと React が片付けの関数だと思い、閉じるときに画面が落ちる
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const names = parts.filter((p) => p.heading).map((p) => `「${p.label}」`);
  const marks = parts.length - names.length;
  return (
    <div ref={box} role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <p className="min-w-0 flex-1 basis-52 font-semibold">
        まだ保存していません。
        {names.length > 0 && `${names.join("")}は見出しだけで、中身がありません。`}
        {marks > 0 && `記号だけの行が ${marks} つあります。`}
      </p>
      <button type="button" onClick={onDrop} className={`${BUTTON} bg-slate-900 text-white hover:bg-slate-800`}>
        消して保存
      </button>
      <button type="button" onClick={onKeep} className={`${BUTTON} border border-amber-300 bg-white hover:bg-amber-100`}>
        このまま保存
      </button>
      <button type="button" onClick={onCancel} className="min-h-9 px-2">
        続きを書く
      </button>
    </div>
  );
}
