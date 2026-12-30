"use client";

import { useStudio } from "../studio-context";

/** 白紙から書く記事 (コラム) で、素材と設定の欄を出し入れする (PC。スマホは下のタブ) */
export function PaneToggles() {
  const studio = useStudio();
  if (!studio) return null;
  return (
    <div className="flex gap-2 max-md:hidden">
      {(["materials", "side"] as const).map((pane) => (
        <button key={pane} type="button" aria-pressed={studio.open[pane]} onClick={() => studio.toggleOpen(pane)} className="chip">
          {pane === "materials" ? "素材" : "設定"}
        </button>
      ))}
    </div>
  );
}
