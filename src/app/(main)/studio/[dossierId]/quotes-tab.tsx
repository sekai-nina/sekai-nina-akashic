"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Plus } from "lucide-react";
import { FoldingMaterial } from "@/components/material-preview";
import { ExcerptStep } from "@/components/workflow/excerpt-step";
import {
  applyExcerptsAction as applyMeetGreetExcerpts,
  proposeExcerptsAction as proposeMeetGreetExcerpts,
} from "@/app/(main)/meetgreets/actions";
import {
  applyExcerptsAction as applyLiveExcerpts,
  proposeExcerptsAction as proposeLiveExcerpts,
} from "@/app/(main)/lives/actions";
import { blockquote, QUOTES_HEADING } from "@/lib/article-workflow/render";
import { MEETGREET_REPORTS_LAYOUT } from "@/lib/meetgreet/article";
import { LIVE_REPORTS_LAYOUT } from "@/lib/article-workflow/templates/live";
import type { SectionSpec } from "@/lib/articles/section-insert";
import { useStudio } from "../studio-context";
import { studioQuotesAction, type StudioQuoteBlog } from "./actions";
import type { MaterialSourceRef } from "./material-source";
import { useStudioInsert } from "./use-studio-insert";

export interface StudioContainer {
  kind: "meetgreet" | "live";
  id: string;
}

/** 「本人の感想」の章。無ければ「ファンのレポ」「関連メディア」より前に作る (記事の章の順) */
export function quotesSection(kind: StudioContainer["kind"]): SectionSpec {
  const reports = kind === "meetgreet" ? MEETGREET_REPORTS_LAYOUT : LIVE_REPORTS_LAYOUT;
  return { heading: QUOTES_HEADING, before: [reports.heading, "## 関連メディア"] };
}

/** 記事の「本人の感想」と同じ形: 抜粋の引用 → ブログごとに 1 行の出典 */
export function quoteBlock(blog: StudioQuoteBlog, excerpts: string[], sourceNo: number): string {
  const cite = blog.url ? `[${blog.label}（${blog.date}）](${blog.url})` : `${blog.label}（${blog.date}）`;
  return [...excerpts.map(blockquote), `*引用: ${cite}*^[${sourceNo}]`].join("\n\n");
}

/** 抜粋の先頭行が本文の引用にあるか (入れたかどうかの目安) */
function inBody(body: string, excerpt: string): boolean {
  const first = excerpt.split("\n").find((l) => l.trim())?.trim();
  return !!first && body.includes(`> ${first}`);
}

/**
 * ミーグリ・ライブの「感想」タブ。
 * 1. ブログ本文から AI に抜粋 (本人の感想) を提案させ、選んで企画に入れる (準備画面と同じ ExcerptStep)
 * 2. 抜粋のあるブログを「本人の感想」の章に引用で入れる (出典の ^[n] つき)
 */
export function QuotesTab({
  dossierId,
  articleId,
  container,
  sources,
  load: fetchQuotes = studioQuotesAction,
}: {
  dossierId: string;
  articleId: string | null;
  container: StudioContainer;
  sources: MaterialSourceRef[];
  /** 読み込みの差し替え (画面の確認用。既定は Server Action) */
  load?: typeof studioQuotesAction;
}) {
  const studio = useStudio();
  const body = studio?.editor?.body ?? "";
  const insert = useStudioInsert(articleId, sources);
  const [blogs, setBlogs] = useState<StudioQuoteBlog[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetchQuotes(dossierId)
        .then(setBlogs)
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "抜粋を読めませんでした")),
    [dossierId, fetchQuotes]
  );
  useEffect(() => {
    void load();
  }, [load]);

  const meetgreet = container.kind === "meetgreet";
  const propose = () => (meetgreet ? proposeMeetGreetExcerpts(container.id) : proposeLiveExcerpts(container.id));
  const apply = async (inputs: Parameters<typeof applyMeetGreetExcerpts>[1]) => {
    const res = meetgreet ? await applyMeetGreetExcerpts(container.id, inputs) : await applyLiveExcerpts(container.id, inputs);
    if (res.ok) await load();
    return res;
  };

  return (
    <div className="space-y-4">
      <section>
        <h3 className="mb-1 text-xs font-semibold text-slate-600">本文に入れる</h3>
        <p className="mb-2 text-[0.72rem] text-slate-500">
          抜粋のあるブログを「本人の感想」の章に引用で入れます (出典の ^[n] つき)。抜粋は下の「抜粋を提案」で付けます
        </p>
        {error && <p className="text-[0.72rem] text-red-700">{error}</p>}
        {insert.error && <p className="text-[0.72rem] text-red-700">{insert.error}</p>}
        {!blogs ? (
          <p className="flex items-center gap-1 text-xs text-slate-400">
            <Loader2 size={12} className="animate-spin" /> 読み込み中…
          </p>
        ) : blogs.length === 0 ? (
          <p className="text-xs text-slate-400">抜粋のあるブログはまだありません</p>
        ) : (
          <ul className="space-y-2">
            {blogs.map((b) => {
              const missing = b.excerpts.filter((e) => !inBody(body, e));
              const key = `q:${b.assetId}`;
              return (
                <li key={b.assetId} className="rounded-md border border-slate-200 bg-white p-2">
                  <p className="text-xs font-medium text-slate-800">
                    {b.label} <span className="font-normal text-slate-400">{b.date}</span>
                  </p>
                  {b.excerpts.map((e, i) => (
                    <FoldingMaterial key={i} excerpt={e} excerptLabel={b.excerpts.length > 1 ? `抜粋 ${i + 1}/${b.excerpts.length}` : "抜粋"} />
                  ))}
                  <div className="mt-1.5 flex justify-end">
                    {missing.length === 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-[0.72rem] text-emerald-700">
                        <Check size={11} /> 本文にあります
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={!insert.canInsertBlock}
                        onClick={() =>
                          insert.insertBlock(
                            { key, assetId: b.assetId, label: b.label },
                            quotesSection(container.kind),
                            (n) => quoteBlock(b, missing, n)
                          )
                        }
                        className="inline-flex items-center gap-0.5 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[0.72rem] text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        {insert.pendingKey === key ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                        感想の章に入れる{missing.length < b.excerpts.length ? ` (残り ${missing.length})` : ""}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {!articleId && <p className="mt-2 text-[0.72rem] text-slate-500">記事を作ると本文に入れられます</p>}
      </section>
      <section className="border-t border-slate-100 pt-3">
        <h3 className="mb-1 text-xs font-semibold text-slate-600">抜粋を提案</h3>
        <ExcerptStep kind={container.kind} onPropose={propose} onApply={apply} />
      </section>
    </div>
  );
}
