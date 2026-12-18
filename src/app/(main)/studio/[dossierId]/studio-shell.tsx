"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { rememberStudio } from "@/components/last-studio-store";
import { cn } from "@/lib/utils";
import {
  StudioContext,
  type StudioContextValue,
  type StudioEditorApi,
  type StudioEditorState,
  type StudioPane,
} from "../studio-context";
import "../studio.css";

const PANES: { key: StudioPane; label: string }[] = [
  { key: "materials", label: "素材" },
  { key: "body", label: "本文" },
  { key: "side", label: "出典・AI" },
];

/**
 * 作業台の枠。PC は 素材 | 本文 (+ 右の欄) を横に並べ、スマホは下のタブで 1 枚ずつ出す。
 * 隠すのは CSS (`studio.css`) だけで、どの枚も外さない (エディタの入力・カーソルを保つ)。
 */
export function StudioShell({
  header,
  materials,
  children,
  hasSide,
  studio,
}: {
  /** 「作業台に送る」の宛先として覚える */
  studio: { dossierId: string; title: string; articleId: string | null };
  header: ReactNode;
  materials: ReactNode;
  /** 本文 (`.studio-body`) と右の欄 (`.studio-side`) */
  children: ReactNode;
  /** 右の欄があるか (記事がまだ無いときは本文の枠に生成を出すので無い) */
  hasSide: boolean;
}) {
  const [pane, setPane] = useState<StudioPane>("body");
  const [editor, setEditor] = useState<StudioEditorState | null>(null);
  const apiRef = useRef<StudioEditorApi | null>(null);
  const [activeNo, setActiveNo] = useState<number | null>(null);
  const value = useMemo<StudioContextValue>(
    () => ({
      editor,
      setEditor,
      apiRef,
      showPane: (p) => {
        if (window.matchMedia("(max-width: 767px)").matches) setPane(p);
      },
      activeNo,
      setActiveNo,
    }),
    [editor, activeNo]
  );
  const { dossierId, title, articleId } = studio;
  useEffect(() => {
    rememberStudio({ dossierId, title, articleId });
  }, [dossierId, title, articleId]);
  const panes = hasSide ? PANES : PANES.filter((p) => p.key !== "side");

  return (
    <StudioContext.Provider value={value}>
      <div className="studio" data-pane={pane}>
        {header}
        <div className="grid grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
          <aside className="studio-materials min-w-0 md:sticky md:top-0 md:max-h-[calc(100dvh-3rem)] md:overflow-auto">
            {materials}
          </aside>
          <div className="min-w-0">{children}</div>
        </div>
        <nav
          aria-label="作業台の表示"
          className="md:hidden fixed bottom-0 inset-x-0 z-30 flex border-t border-slate-200 bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)]"
        >
          {panes.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={pane === p.key}
              onClick={() => setPane(p.key)}
              className={cn(
                "flex-1 py-3 text-xs",
                pane === p.key ? "text-indigo-700 font-semibold border-t-2 border-indigo-600 -mt-px" : "text-slate-500"
              )}
            >
              {p.label}
              {p.key === "body" && editor?.changed ? " ●" : ""}
            </button>
          ))}
        </nav>
      </div>
    </StudioContext.Provider>
  );
}
