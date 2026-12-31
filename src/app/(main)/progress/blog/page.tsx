import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { listBlogQuoteProgress } from "@/lib/domain/blog-quotes";
import { QUOTE_PICK_LABELS } from "@/lib/utils";
import { BlogQuoteList } from "./blog-quote-list";

/**
 * 本人ブログ → 言葉記事の進捗 (#206)。
 * ブログ 1 本 = 1 行で、未着手 / 作業中 / 記事化済み / 対象外 を出し、そこから記事づくりに入る。
 */
export default async function BlogProgressPage() {
  const session = await auth();
  if (!session?.user) notFound();
  const rows = await listBlogQuoteProgress(session.user);
  const editable = session.user.role === "admin" || session.user.role === "member";

  return (
    <>
      <p className="text-slate-500 text-sm mb-4">
        本人ブログ 1 本につき言葉記事 1 本。範囲を選んで記事にし、名言集に載せる一節を選ぶ。
        <Link href="/quotes" className="tap text-teal-700 hover:underline">
          {QUOTE_PICK_LABELS.drafts}をまとめて見る →
        </Link>
      </p>
      <BlogQuoteList rows={rows} editable={editable} />
    </>
  );
}
