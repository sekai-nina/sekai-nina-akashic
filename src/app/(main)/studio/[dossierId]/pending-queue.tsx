import Link from "next/link";
import { listPendingDossiers } from "@/lib/domain/dossier-sync-queue";
import { getClipMedia } from "@/lib/domain/nina-appearance";
import { ARTICLE_WORKFLOW_LABELS as L } from "@/lib/utils";
import { PendingClips } from "@/app/(main)/dossiers/[id]/article/pending-clips";

/**
 * 作業台の「AI・準備」に出す反映待ち (旧 `/dossiers/[id]/article` の下にあったもの)。
 * まだ記事に載っていないクリップの一覧と、次の反映待ちの企画への送り。
 * 全企画を突き合わせるので重い (本番 1〜2 秒)。作業台の描画を待たせないよう `<Suspense>` の中で読む
 */
export async function StudioPendingQueue({
  user,
  dossierId,
}: {
  user: Parameters<typeof listPendingDossiers>[0];
  dossierId: string;
}) {
  const queue = await listPendingDossiers(user);
  const unreflected = queue.find((p) => p.dossierId === dossierId)?.clips ?? [];
  const clipMedia = Object.fromEntries(await getClipMedia(user.clearance, unreflected.map((c) => c.assetId)));
  // 並びは一覧の「反映待ち」タブと同じ (新しい順) で、いまの企画の次。片付いて列から消えていたら先頭へ
  const here = queue.findIndex((p) => p.dossierId === dossierId);
  const others = queue.filter((p) => p.dossierId !== dossierId);
  const nextPending = others[here === -1 ? 0 : here] ?? others[0] ?? null;
  if (unreflected.length === 0 && here === -1 && !nextPending) return null;
  return (
    <>
      {unreflected.length > 0 && (
        <section className="rounded-lg border border-amber-200 bg-white p-3">
          <h2 className="mb-2 text-xs font-semibold text-slate-600">{L.pendingClips(unreflected.length)}</h2>
          <PendingClips clips={unreflected} media={clipMedia} />
        </section>
      )}
      <section className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <p className="text-xs text-slate-500">
          {L.pendingQueue(queue.length)}
          {nextPending ? "" : ` · ${L.noMorePending}`}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/studio?filter=pending" className="text-xs text-slate-600 hover:underline">
            {L.backToPendingList}
          </Link>
          {nextPending && (
            <Link
              href={`/studio/${nextPending.dossierId}`}
              className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-3 py-1.5 text-xs text-white hover:bg-indigo-700"
            >
              {L.nextPending}
              {nextPending.title ? `: ${nextPending.title}` : ""} →
            </Link>
          )}
        </div>
      </section>
    </>
  );
}
