import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { listBlogClipStates, listBlogQuoteProgress } from "@/lib/domain/blog-quotes";
import { QUOTE_PICK_LABELS } from "@/lib/utils";
import { BlogQuoteList } from "./blog-quote-list";

/**
 * 本人ブログ → 言葉記事の進捗 (#206)。
 * ブログ 1 本 = 1 行で、未着手 / 作業中 / 記事化済み / 対象外 を出し、そこから記事づくりに入る。
 */
export default async function BlogProgressPage() {
  const session = await auth();
  if (!session?.user) notFound();
  const [rows, clips] = await Promise.all([listBlogQuoteProgress(session.user), listBlogClipStates(session.user)]);
  const editable = session.user.role === "admin" || session.user.role === "member";

  return (
    <>
      <BlogQuoteList rows={rows.map((r) => ({ ...r, clips: clips[r.assetId] ?? null }))} editable={editable} />
      <Link href="/quotes" className="section-link mt-4">
        {QUOTE_PICK_LABELS.drafts}をまとめて見る <ArrowRight size={14} aria-hidden className="ml-1" />
      </Link>
    </>
  );
}
