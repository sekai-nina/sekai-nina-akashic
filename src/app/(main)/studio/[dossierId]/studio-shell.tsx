"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { rememberStudio } from "@/components/last-studio-store";
import { cn } from "@/lib/utils";
import {
  StudioContext,
  type StudioContextValue,
  type StudioEditorApi,
  type StudioUnsavedApi,
  type StudioEditorState,
  type StudioAssistNote,
  type StudioPane,
} from "../studio-context";
import "../studio.css";
import type { BudgetView } from "@/lib/fitan/types";
import { ResizeHandle } from "./resize-handle";

const PANES: { key: StudioPane; label: string }[] = [
  { key: "materials", label: "素材" },
  { key: "body", label: "本文" },
  { key: "side", label: "出典・AI" },
];

/**
 * 作業台の枠。PC は 素材 | 本文 (+ 右の欄) を横に並べ、スマホは下のタブで 1 枚ずつ出す。
 * PC の境目はドラッグで動かせ、幅はこの端末に覚える (`ResizeHandle`)。見返している間は素材の欄を広げる (幅は別に覚える)。
 * 隠すのは CSS (`studio.css`) だけで、どの枚も外さない (エディタの入力・カーソルを保つ)。
 */
export function StudioShell({
  header,
  materials,
  children,
  hasSide,
  studio,
  fitan = null,
  initialTab = null,
}: {
  /** 「作業台に送る」の宛先として覚える */
  studio: { dossierId: string; title: string; articleId: string | null };
  header: ReactNode;
  materials: ReactNode;
  /** 本文 (`.studio-body`) と右の欄 (`.studio-side`) */
  children: ReactNode;
  /** 右の欄があるか (記事がまだ無いときは本文の枠に生成を出すので無い) */
  hasSide: boolean;
  /** ふぃたんの今月の残り。使えないなら null (本文の上に「AI に頼む」を出す) */
  fitan?: BudgetView | null;
  /** 開いたときに出す素材の欄のタブ (`?tab=sketch`。映像の衣装を選んだあとに来る) */
  initialTab?: "sketch" | null;
}) {
  const [pane, setPane] = useState<StudioPane>(initialTab ? "materials" : "body");
  const [editor, setEditor] = useState<StudioEditorState | null>(null);
  const apiRef = useRef<StudioEditorApi | null>(null);
  const unsavedRef = useRef<StudioUnsavedApi | null>(null);
  const [activeNo, setActiveNo] = useState<number | null>(null);
  const [watching, setWatching] = useState(false);
  const [assistNotes, setAssistNotes] = useState<StudioAssistNote[]>([]);
  const [tabRequest, setTabRequest] = useState<StudioContextValue["tabRequest"]>(initialTab ? { tab: initialTab } : null);
  const [typeChanged, setTypeChanged] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);
  const value = useMemo<StudioContextValue>(
    () => ({
      title: studio.title,
      editor,
      setEditor,
      apiRef,
      unsavedRef,
      showPane: (p) => {
        if (window.matchMedia("(max-width: 767px)").matches) setPane(p);
      },
      activeNo,
      setActiveNo,
      setWatching,
      notify: (message) => {
        if (window.matchMedia("(max-width: 767px)").matches) setToast(message);
      },
      assistNotes,
      setAssistNotes,
      fitan,
      openTab: (tab) => {
        setTabRequest({ tab });
        if (window.matchMedia("(max-width: 767px)").matches) setPane("materials");
      },
      tabRequest,
      typeChanged,
      setTypeChanged,
    }),
    [studio.title, editor, activeNo, assistNotes, fitan, tabRequest, typeChanged]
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
        <div
          className={cn(
            "grid grid-cols-1 gap-4 md:gap-0 items-start",
            watching
              ? "md:grid-cols-[var(--studio-left-watch,clamp(320px,60%,1200px))_16px_minmax(0,1fr)]"
              : "md:grid-cols-[var(--studio-left,260px)_16px_minmax(0,1fr)]"
          )}
        >
          <aside className="studio-materials min-w-0 md:sticky md:top-0 md:max-h-[calc(100dvh-3rem)] md:overflow-auto">
            {materials}
          </aside>
          <ResizeHandle
            cssVar={watching ? "--studio-left-watch" : "--studio-left"}
            storageKey={watching ? "studio-layout:left-watch" : "studio-layout:left"}
            from="left"
            min={220}
            keep={360}
            label="素材の欄の幅"
            className="hidden md:block"
          />
          {/* 本文 | 右の欄 は、この枠の幅で並べるか決める (見返して素材の欄を広げたとき、本文を潰さずに右の欄を下へ) */}
          <div className="@container min-w-0">{children}</div>
        </div>
        {toast && (
          <div role="status" className="md:hidden fixed inset-x-4 bottom-16 z-40 rounded-lg bg-slate-900/90 px-3 py-2 text-center text-xs text-white shadow-lg">
            {toast}
          </div>
        )}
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
