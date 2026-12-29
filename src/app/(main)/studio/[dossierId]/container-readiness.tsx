"use client";

import { Check, Circle } from "lucide-react";
import { QUOTES_HEADING } from "@/lib/article-workflow/render";
import { MEETGREET_REPORTS_LAYOUT } from "@/lib/meetgreet/article";
import { LIVE_REPORTS_LAYOUT } from "@/lib/article-workflow/templates/live";
import { cn } from "@/lib/utils";
import { useStudio } from "../studio-context";

/** 本文の `## 見出し` の章 (次の `## ` まで) */
function sectionText(body: string, heading: string): string | null {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/**
 * ミーグリ・ライブの「揃っているもの / まだのもの」。
 * 本人のブログは開催から 1 週間ほどで揃うので、無ければ「待ち」と分かるように出す。
 * 本文の章はエディタの今の本文から数える (保存前の変更も反映する)
 */
export function ContainerReadiness({
  kind,
  ninaBlogs,
  keptReports,
  hasSketch,
}: {
  kind: "meetgreet" | "live";
  /** 素材にある本人のブログの数 */
  ninaBlogs: number;
  /** 採用したレポの数 */
  keptReports: number;
  hasSketch: boolean;
}) {
  const body = useStudio()?.editor?.body ?? null;
  const reportsHeading = (kind === "meetgreet" ? MEETGREET_REPORTS_LAYOUT : LIVE_REPORTS_LAYOUT).heading;
  const quotes = body === null ? null : sectionText(body, QUOTES_HEADING);
  const reports = body === null ? null : sectionText(body, reportsHeading);
  const quoteCount = quotes ? (quotes.match(/^\*引用: /gm) ?? []).length : 0;
  const embedCount = reports ? (reports.match(/^!\[[^\]]*\]\(https:\/\/(x|twitter)\.com\//gm) ?? []).length : 0;

  const rows: { done: boolean; label: string; note?: string }[] = [
    {
      done: ninaBlogs > 0,
      label: `本人のブログ ${ninaBlogs} 件`,
      note: ninaBlogs > 0 ? undefined : "まだ素材にありません。開催から 1 週間ほどで届きます（「候補」タブで取り込み）",
    },
    {
      done: keptReports > 0,
      label: `採用したレポ ${keptReports} 件`,
      note: keptReports > 0 ? undefined : "「レポ」タブで集めて採用を決めます",
    },
    { done: hasSketch, label: hasSketch ? "スケッチ 確定" : "スケッチ まだ", note: hasSketch ? undefined : "「スケッチ」タブで作ります（記事のサムネ）" },
  ];
  if (body !== null) {
    rows.push(
      { done: quoteCount > 0, label: `本文の「本人の感想」 引用 ${quoteCount} 件`, note: quoteCount > 0 ? undefined : "「感想」タブから入れます" },
      { done: embedCount > 0, label: `本文の「ファンのレポ」 ${embedCount} 件`, note: embedCount > 0 ? undefined : "「レポ」タブから入れます" }
    );
  }

  return (
    <ul className="mt-2 space-y-1" aria-label="揃っているもの">
      {rows.map((r) => (
        <li key={r.label} className="flex items-start gap-1.5 text-xs">
          {r.done ? (
            <Check size={13} className="mt-px shrink-0 text-emerald-600" aria-label="済み" />
          ) : (
            <Circle size={11} className="mt-0.5 shrink-0 text-amber-500" aria-label="まだ" />
          )}
          <span className={cn(r.done ? "text-slate-700" : "text-slate-800")}>
            {r.label}
            {r.note && <span className="block text-[0.72rem] text-slate-500">{r.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
