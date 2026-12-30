import type { ReactNode } from "react";
import Link from "next/link";
import { getDossierMaterialState, listPendingDossiers, type PendingClip } from "@/lib/domain/dossier-sync-queue";
import { getClipMedia } from "@/lib/domain/nina-appearance";
import { formatDate, STUDIO_MATERIAL_LABELS as L } from "@/lib/utils";
import { MaterialStrip, SkippedMaterials, type StripClip, type StripMode } from "./material-strip";

type User = Parameters<typeof listPendingDossiers>[0];

async function toStrip(user: User, clips: PendingClip[]): Promise<StripClip[]> {
  if (clips.length === 0) return [];
  const media = await getClipMedia(user.clearance, clips.map((c) => c.assetId));
  return clips.map(({ canonicalDate, createdAt, ...c }) => ({
    ...c,
    at: createdAt.toISOString(),
    date: canonicalDate ? formatDate(canonicalDate) : null,
    media: media.get(c.assetId) ?? null,
  }));
}

/** 本文の上に出す、記事に入れていない素材。この企画だけを見る (全企画の突き合わせはしない) */
export async function StudioMaterialStrip({ user, dossierId, articleId, mode, live, nina, chooser }: { user: User; dossierId: string; articleId: string | null; mode: StripMode; live: boolean; nina: boolean; chooser?: ReactNode }) {
  const { clips, skipped } = await getDossierMaterialState(user, dossierId);
  const views = await toStrip(user, [...clips, ...skipped]);
  return <MaterialStrip dossierId={dossierId} articleId={articleId} mode={mode} live={live} nina={nina} chooser={chooser} clips={views.slice(0, clips.length)} skipped={views.slice(clips.length)} />;
}

/** 「AI・準備」に出す、「入れない」にした素材 */
export async function StudioSkippedMaterials({ user, dossierId }: { user: User; dossierId: string }) {
  const { skipped } = await getDossierMaterialState(user, dossierId);
  return skipped.length > 0 ? <SkippedMaterials dossierId={dossierId} clips={await toStrip(user, skipped)} /> : null;
}

/**
 * 入れていない素材のある、次の企画への送り。
 * 全企画を突き合わせるので重い (本番 1〜2 秒)。作業台の描画を待たせないよう `<Suspense>` の中で読む
 */
export async function StudioPendingQueue({ user, dossierId }: { user: User; dossierId: string }) {
  const queue = await listPendingDossiers(user);
  // 並びは一覧の「入れていない素材」タブと同じ (新しい順) で、いまの企画の次。片付いて列から消えていたら先頭へ
  const here = queue.findIndex((p) => p.dossierId === dossierId);
  const others = queue.filter((p) => p.dossierId !== dossierId);
  const next = others[here === -1 ? 0 : here] ?? others[0] ?? null;
  if (here === -1 && !next) return null;
  return (
    <section className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="text-xs text-slate-500">
        {L.queue(queue.length)}
        {next ? "" : ` · ${L.last}`}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/studio?filter=pending" className="section-link min-h-11">
          {L.backToList}
        </Link>
        {next && (
          <Link href={`/studio/${next.dossierId}`} className="btn max-w-full !whitespace-normal">
            {L.next}
            {next.title ? `: ${next.title}` : ""} →
          </Link>
        )}
      </div>
    </section>
  );
}
