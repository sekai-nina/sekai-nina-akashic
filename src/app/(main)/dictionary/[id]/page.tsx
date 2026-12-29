import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getEntry } from "@/lib/domain/dictionary";
import { EntryEditor } from "./entry-editor";
import { PageBackLink } from "@/components/page-back-link";

/** 辞典の項目の編集。意味・読み・数える書き方・使用例・関連・サイトに出すか */
export default async function DictionaryEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) notFound();
  const { id } = await params;
  const entry = await getEntry(session.user.clearance, id);
  if (!entry) notFound();
  const canEdit = ["admin", "member"].includes(session.user.role);

  // 選んだ記事のうち、数え直しの候補 (stats.articles) に無いもののタイトル。Article は非保護テーブル
  const suggested = new Set(entry.stats.articles.map((a) => a.id));
  const missing = entry.articleIds.filter((a) => !suggested.has(a));
  const extraArticles = missing.length
    ? await prisma.article.findMany({ where: { id: { in: missing } }, select: { id: true, shortId: true, title: true } })
    : [];

  return (
    <div className="max-w-6xl mx-auto">
      <PageBackLink href="/dictionary?tab=entries" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700">
        <ChevronLeft className="h-4 w-4" />
        辞典の項目
      </PageBackLink>
      <EntryEditor
        canEdit={canEdit}
        entry={{
          id: entry.id,
          shortId: entry.shortId,
          headword: entry.headword,
          reading: entry.reading,
          kind: entry.kind,
          meaning: entry.meaning,
          patterns: entry.patterns,
          published: entry.published,
          relatedIds: entry.relatedIds,
          articleIds: entry.articleIds,
          readingUnconfirmed: entry.readingUnconfirmed,
          partOfSpeech: entry.partOfSpeech,
          moreSenses: entry.moreSenses,
          supplement: entry.supplement,
          aliases: entry.aliases,
          symbolName: entry.symbolName,
          firstAt: entry.firstAt?.toISOString() ?? null,
          statsAt: entry.statsAt?.toISOString() ?? null,
          examples: entry.examples,
          first: entry.first,
        }}
        stats={entry.stats}
        others={entry.others}
        articles={[...entry.stats.articles, ...extraArticles]}
      />
    </div>
  );
}
