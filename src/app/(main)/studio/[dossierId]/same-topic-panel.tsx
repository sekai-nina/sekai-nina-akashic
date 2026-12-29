import Link from "next/link";
import { listSameTopicArticles, type SameTopicArticle } from "@/lib/domain/same-topic-articles";
import { ARTICLE_TYPE_LABELS } from "@/lib/utils";

/**
 * スナップの作業台の右の欄に出す「同じ話題の記事」。新しく作る前に既存の記事があるか (あれば追記) を確かめる。
 * 記事があれば、題とタグが近い記事 (本文の [[リンク]] の候補) にもなる。`<Suspense>` の中で読む
 */
export async function StudioSameTopicPanel({
  dossierTitle,
  article,
}: {
  dossierTitle: string;
  article: { id: string; title: string; tags: unknown } | null;
}) {
  const tags = Array.isArray(article?.tags) ? article.tags.filter((t): t is string => typeof t === "string") : [];
  const rows = await listSameTopicArticles({
    dossierTitle,
    article: article ? { id: article.id, title: article.title, tags } : null,
  });
  const byTitle = rows.filter((r) => r.titleMatch);
  const byTag = rows.filter((r) => !r.titleMatch);

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
      <h2 className="text-xs font-semibold text-slate-600">同じ話題の記事</h2>
      <p className="mt-0.5 text-[0.72rem] text-slate-500">
        {article
          ? "題やタグが近い記事。本文から [[題]] でつなげられます"
          : "同じ話題の記事が既にあれば、新しく作らずにその記事に追記します (その記事の作業台で素材を足す)"}
      </p>
      {rows.length === 0 ? (
        <p className="mt-2 text-[0.72rem] text-slate-400">見つかりませんでした</p>
      ) : (
        <div className="mt-2 space-y-2">
          {byTitle.length > 0 && <Group label="題が近い" rows={byTitle} />}
          {byTag.length > 0 && <Group label="タグが重なる" rows={byTag} />}
        </div>
      )}
    </section>
  );
}

function Group({ label, rows }: { label: string; rows: SameTopicArticle[] }) {
  return (
    <div>
      <h3 className="text-[0.72rem] text-slate-400">{label}</h3>
      <ul className="mt-0.5 divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-2 py-1">
            <Link href={`/articles/${r.shortId}`} className="min-w-0 flex-1 truncate text-xs text-indigo-700 hover:underline">
              {r.title}
            </Link>
            {r.type && <span className="shrink-0 text-[0.72rem] text-slate-400">{ARTICLE_TYPE_LABELS[r.type]}</span>}
            {r.draft && <span className="shrink-0 text-[0.72rem] text-amber-700">下書き</span>}
            {r.sharedTags.length > 0 && (
              <span className="shrink-0 max-w-[8rem] truncate text-[0.72rem] text-slate-400">#{r.sharedTags.join(" #")}</span>
            )}
            {r.dossierId && (
              <Link href={`/studio/${r.dossierId}`} className="shrink-0 text-[0.72rem] text-slate-500 hover:text-indigo-700 hover:underline">
                作業台
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
