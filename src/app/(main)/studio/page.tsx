import Link from "next/link";
import { Hammer, Plus } from "lucide-react";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { listDossiers, listPublishedDossierIds } from "@/lib/domain/dossiers";
import { listPendingDossiers } from "@/lib/domain/dossier-sync-queue";
import { StudioListTabs } from "@/components/studio-list-tabs";
import { DossierGrid, type PendingByDossier } from "@/app/(main)/dossiers/dossier-grid";

/** 作業台の一覧 (旧 `/dossiers` の企画一覧)。カードを押すと作業台 (`/studio/[dossierId]`) が開く */
export default async function StudioListPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const { filter } = await searchParams;
  const session = await auth();
  if (!session?.user) notFound();

  // 反映待ちは重い (本番 1〜2 秒) ので待たずに渡し、一覧を先に出す
  const pending: Promise<PendingByDossier> = listPendingDossiers(session.user).then((ps) =>
    Object.fromEntries(ps.map((p) => [p.dossierId, { count: p.clips.length, at: p.latestAt.toISOString() }]))
  );
  // 一覧の取得が失敗して返らないときに、未処理の reject にならないように
  pending.catch(() => {});
  const [dossiers, published] = await Promise.all([listDossiers(session.user), listPublishedDossierIds()]);

  return (
    <div className="tap-scope max-w-5xl mx-auto">
      <StudioListTabs />
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 basis-md grow">
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Hammer className="h-6 w-6 text-indigo-600" />
            作業台
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            1 つの企画 (記事の素材箱) が 1 つの作業台。素材を集め、本文を書き、AI に組み込ませて保存する。クリップから組むか、タイトルが決まっていれば最初から作る
          </p>
        </div>
        <Link
          href="/dossiers/new"
          className="tap shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors"
        >
          <Plus className="h-4 w-4" />
          新しい企画
        </Link>
      </div>

      <DossierGrid
        initialFilter={filter}
        pending={pending}
        currentUserId={session.user.id}
        dossiers={dossiers.map((d) => ({
          id: d.id,
          title: d.title,
          summary: d.summary,
          classification: d.classification,
          viewMode: d.viewMode,
          editMode: d.editMode,
          ownerId: d.ownerId,
          ownerName: d.owner.name,
          itemCount: d._count.items,
          placeCount: d._count.placeCandidates,
          createdAt: d.createdAt.toISOString(),
          articleCount: d._count.articles,
          published: published.has(d.id),
          articles: d.articles,
        }))}
      />
    </div>
  );
}
