"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import type { BlogClipState, BlogQuoteRow, BlogQuoteStatus } from "@/lib/domain/blog-quotes";
import { BLOG_QUOTE_STATUS_LABELS, cn } from "@/lib/utils";
import { setBlogQuoteExcludedAction, startBlogQuoteAction } from "./actions";

type Row = BlogQuoteRow & { clips: BlogClipState | null };

/** 記事になったものは「全部」で見る */
const FILTERS = ["todo", "in_progress", "excluded"] as const satisfies BlogQuoteStatus[];
const TITLES: Record<(typeof FILTERS)[number] | "all", string> = {
  todo: "まだ記事にしていないブログ",
  in_progress: "記事を作っているブログ",
  excluded: "記事にしないブログ",
  all: "坂井新奈のブログ",
};
const BADGE: Record<Exclude<BlogQuoteStatus, "todo">, string> = {
  in_progress: "bg-amber-100 text-amber-800",
  done: "bg-emerald-100 text-emerald-800",
  excluded: "bg-slate-200 text-slate-600",
};

export function BlogQuoteList({ rows, editable }: { rows: Row[]; editable: boolean }) {
  const [filter, setFilter] = useState<keyof typeof TITLES>("todo");
  const of = (f: keyof typeof TITLES) => (f === "all" ? rows : rows.filter((r) => r.status === f));
  const shown = of(filter);

  return (
    <section>
      <div className="section-head section-head--rule">
        <h2>{TITLES[filter]}</h2>
        <span className="shrink-0 text-sm tabular-nums text-slate-500">{filter === "all" ? `${rows.length}本` : `${shown.length} / ${rows.length}本`}</span>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="絞り込み">
        {[...FILTERS, "all" as const].map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className="chip tabular-nums">
            {f === "all" ? "全部" : BLOG_QUOTE_STATUS_LABELS[f]} {of(f).length}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="py-8 text-sm text-slate-500">{filter === "todo" ? "まだ記事にしていないブログはありません。" : "ありません。"}</p>
      ) : (
        <ul className="mt-1">
          {shown.map((r) => (
            <BlogRow key={r.assetId} row={r} editable={editable} />
          ))}
        </ul>
      )}
    </section>
  );
}

function BlogRow({ row, editable }: { row: Row; editable: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [excluding, setExcluding] = useState(false);
  const [note, setNote] = useState("名言なし");

  function run(fn: () => Promise<{ ok: true; href?: string } | { ok: false; error: string }>) {
    setError(null);
    startTransition(async () => {
      const res = await fn();
      if (!res.ok) return setError(res.error);
      setExcluding(false);
      if (res.href) router.push(res.href);
    });
  }

  const go = <ArrowRight size={14} aria-hidden className="ml-1" />;
  return (
    <li className="border-b border-slate-200 px-1.5 py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <Link href={`/assets/${row.assetId}`} prefetch={false} className="line-clamp-2 font-bold leading-normal text-slate-900 hover:underline">
            {row.name}
          </Link>
          <p className="flex flex-wrap items-center gap-x-3 text-sm text-slate-500">
            <span className="tabular-nums">{row.date?.replaceAll("-", "/") ?? "日付不明"}</span>
            {row.clips?.done ? <span>クリップし切った</span> : !!row.clips?.count && <span>クリップ {row.clips.count}</span>}
            {row.dossier && <span>企画あり</span>}
            <a href={row.url} target="_blank" rel="noreferrer" className="hover:underline max-sm:hidden">
              元のブログ
            </a>
            {row.article && (
              <>
                <Link href={`/articles/${row.article.shortId}`} prefetch={false} className="hover:underline">
                  記事を見る
                </Link>
                <span>名言 {row.article.quoteCount}</span>
                {row.article.draft && <span className="text-amber-700">下書き</span>}
                {row.article.dirty && <span className="text-amber-700">未 push</span>}
              </>
            )}
            {row.status === "excluded" && row.note && <span>理由: {row.note}</span>}
            {editable && row.status === "todo" && (
              <button type="button" disabled={pending} aria-expanded={excluding} onClick={() => setExcluding((v) => !v)} className="tap text-slate-500 underline decoration-slate-300 underline-offset-4 hover:text-slate-800">
                対象外にする
              </button>
            )}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3">
          {pending && <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-label="保存中" />}
          {row.status !== "todo" && <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-bold", BADGE[row.status])}>{BLOG_QUOTE_STATUS_LABELS[row.status]}</span>}
          {editable && row.status === "todo" && (
            <button type="button" disabled={pending} onClick={() => run(() => startBlogQuoteAction(row.assetId))} className="section-link">
              始める {go}
            </button>
          )}
          {editable && row.status === "in_progress" && row.dossier && (
            <Link href={`/studio/${row.dossier.id}`} prefetch={false} className="section-link">
              作業台を開く {go}
            </Link>
          )}
          {editable && row.article && (
            <Link href={`/quotes/${row.article.shortId}`} prefetch={false} className="section-link">
              名言を選ぶ {go}
            </Link>
          )}
          {editable && row.status === "excluded" && (
            <button type="button" disabled={pending} onClick={() => run(() => setBlogQuoteExcludedAction(row.assetId, false, ""))} className="section-link">
              戻す
            </button>
          )}
        </div>
      </div>

      {excluding && (
        <form
          className="mt-2 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => setBlogQuoteExcludedAction(row.assetId, true, note));
          }}
        >
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} aria-label="理由（任意）" placeholder="理由（任意）" className="input min-w-0 max-w-xs flex-1" />
          <button type="submit" disabled={pending} className="btn shrink-0">
            対象外にする
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-1 text-sm text-red-700">{error}</p>}
    </li>
  );
}
