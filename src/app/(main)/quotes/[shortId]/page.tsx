import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { auth } from "@/lib/auth";
import { getQuoteArticlePassages, nextQuoteDraft } from "@/lib/domain/blog-quotes";
import { QuotePicker } from "./quote-picker";
import { PageBackLink } from "@/components/page-back-link";
import { QUOTE_PICK_LABELS as L } from "@/lib/utils";

interface Props {
  params: Promise<{ shortId: string }>;
}

/**
 * 言葉記事の「名言集に載せる所」を選んで、そのまま公開する (#206)。
 * 選ぶと本文に `{q}…{/q}` が付く。印そのものは画面に出さない。
 */
export default async function QuotePassagesPage({ params }: Props) {
  const { shortId } = await params;
  const session = await auth();
  if (!session?.user) notFound();
  const [article, { next, rest }] = await Promise.all([getQuoteArticlePassages(shortId), nextQuoteDraft(shortId)]);
  if (!article) notFound();
  const { role } = session.user;

  return (
    <div className="max-w-3xl mx-auto">
      <PageBackLink href="/quotes" className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-600">
        <ArrowLeft size={14} /> {L.drafts}
      </PageBackLink>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-lg font-semibold text-slate-900">{article.title}</h1>
        <Link href={`/articles/${article.shortId}`} className="text-xs text-slate-500 hover:underline">
          記事を開く
        </Link>
      </div>
      {/* 記事を移ったら、選びかけと公開の結果を持ち越さない */}
      <QuotePicker key={shortId} article={article} editable={role === "admin" || role === "member"} canPush={role === "admin"} next={next} rest={rest} />
    </div>
  );
}
