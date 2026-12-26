"use client";

import type { ArticleTemplate } from "@prisma/client";
import { fitanActions, useFitan } from "@/components/fitan/store";
import { askPreset } from "@/lib/article-workflow/shape-guide";
import { MAX_BODY_CHARS } from "@/lib/fitan/limits";
import { useStudio } from "../studio-context";
import { AiAssistPanel } from "./ai-assist";

/**
 * 本文を書く・直す頼みを、ふぃたんのペーンで受けられるか。
 * ペーンを使えない人・止めているとき・今月の残りで本文を書く 1 回分を押さえられないときは false (「AI に頼む」を出す)
 */
export function useCanAskFitan(): boolean {
  const studio = useStudio();
  const { budget } = useFitan();
  if (!studio?.fitan) return false;
  return !(budget ?? studio.fitan).writeExhausted && (studio.editor?.body.length ?? 0) <= MAX_BODY_CHARS;
}

type PanelProps = Parameters<typeof AiAssistPanel>[0];

/** 本文の上の入口。押すとペーンが開き、いまの状態に合う頼みが入る (送るのは人) */
export function AskEntry({ template, materials, panel }: { template: ArticleTemplate | null; materials: number; panel: PanelProps }) {
  const canAsk = useCanAskFitan();
  if (!canAsk) return <AiAssistPanel {...panel} />;
  return <AskFitan template={template} title={panel.articleTitle} body={panel.adapter.getBody()} materials={materials} />;
}

export function AskFitan({ template, title, body, materials, preset }: { template: ArticleTemplate | null; title: string; body: string; materials: number; preset?: string }) {
  const studio = useStudio();
  const { studio: link } = useFitan();
  const text = preset ?? askPreset({ title, template, body, materials, selected: !!link?.selection, notes: studio?.assistNotes.length ?? 0, changed: studio?.typeChanged ?? false });
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <button type="button" onClick={() => fitanActions.compose(text)} className="min-h-10 shrink-0 rounded-md bg-indigo-600 px-4 text-xs font-bold text-white hover:bg-indigo-700 md:min-h-9">
        ふぃたんに頼む
      </button>
      {text && <span className="min-w-0 text-xs text-slate-600">「{text}」</span>}
    </div>
  );
}
