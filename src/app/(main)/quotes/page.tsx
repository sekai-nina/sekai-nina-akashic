import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { auth } from "@/lib/auth";
import { listQuoteDrafts } from "@/lib/domain/blog-quotes";
import { ARTICLE_REVIEW_LABELS, QUOTE_PICK_LABELS as L } from "@/lib/utils";

/** 公開していない言葉記事の一覧。ここから 1 本ずつ、載せる所を選んで公開する (`/quotes/[shortId]`) */
export default async function QuoteDraftsPage() {
  const session = await auth();
  if (!session?.user) notFound();
  const drafts = await listQuoteDrafts();

  return (
    <div className="max-w-3xl mx-auto">
      <h1 className="text-lg font-semibold text-slate-900">
        {L.drafts} <span className="text-sm font-normal text-slate-500">{drafts.length} 本</span>
      </h1>
      <p className="mt-1 text-sm text-slate-500">名言集に載せる所を選んで、そのまま公開できます。</p>
      {drafts.length === 0 ? (
        <p className="mt-6 text-sm text-slate-500">公開を待っている下書きはありません。</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {drafts.map((d) => (
            <li key={d.shortId}>
              <Link href={`/quotes/${d.shortId}`} className="card flex min-h-14 items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-slate-900">{d.title}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">
                    引用 {d.passageCount} ・ {d.selectedCount > 0 ? `載せる所 ${d.selectedCount}` : "まだ選んでいません"}
                    {d.needsReview && <span className="text-violet-700"> ・ {ARTICLE_REVIEW_LABELS.needsReview} (確かめるまで公開できません)</span>}
                  </span>
                </span>
                <ArrowRight size={16} className="shrink-0 text-slate-400" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link href="/progress/blog" className="tap mt-6 inline-flex text-sm text-teal-700 hover:underline">
        まだ記事にしていないブログを見る
      </Link>
    </div>
  );
}
