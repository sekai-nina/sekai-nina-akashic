import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { isMaterialSourceKey, textAssetIdOfKey } from "@/lib/clip-progress/material-items";
import {
  MATERIAL_AUTHOR_FILTERS, MaterialProgressInputError, listMaterialClipProgress, type MaterialAuthorFilter,
} from "@/lib/domain/material-clip-progress";
import { MATERIAL_AUTHOR_FILTER_LABELS as AUTHOR_FILTER_LABELS, MATERIAL_PROGRESS_LABELS as L, MATERIAL_SOURCE_LABELS } from "@/lib/utils";
import { ViewpointNote } from "../viewpoint-note";
import { MaterialProgressButton, MaterialProgressControls } from "../../material-button";

export default async function MaterialProgressPage({ params, searchParams }: {
  params: Promise<{ sourceKey: string }>;
  searchParams: Promise<{ page?: string; author?: string }>;
}) {
  const { sourceKey } = await params;
  if (!isMaterialSourceKey(sourceKey)) notFound();
  const session = await auth();
  if (!session?.user) notFound();
  const sp = await searchParams;
  const requestedPage = Number(sp.page);
  const author = MATERIAL_AUTHOR_FILTERS.find((f) => f === sp.author) ?? "all";
  const progress = await listMaterialClipProgress(session.user, sourceKey, {
    page: Number.isFinite(requestedPage) ? requestedPage : 1, author,
  }).catch((error: unknown) => {
    if (error instanceof MaterialProgressInputError) notFound();
    throw error;
  });
  const editable = ["admin", "member"].includes(session.user.role);
  const href = (page: number, filter: MaterialAuthorFilter = author) =>
    `/progress/materials/${sourceKey}?page=${page}${filter === "all" ? "" : `&author=${filter}`}`;
  const percent = progress.total ? Math.round(progress.done / progress.total * 100) : 0;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="font-semibold">{MATERIAL_SOURCE_LABELS[sourceKey]} — {percent}% {L.done}</h2>
        <p className="mt-1 text-sm text-slate-500">{progress.done} / {progress.total} 件</p>
        <progress className="mt-2 block h-2 w-full appearance-none overflow-hidden rounded-full bg-slate-200 [&::-moz-progress-bar]:bg-teal-600 [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-teal-600" value={progress.done} max={Math.max(1, progress.total)} aria-label={L.clipProgress} />
        <p className="mt-2 text-xs text-slate-500">{L.description}</p>
        <Suspense fallback={<p className="text-xs">&nbsp;</p>}>
          <ViewpointNote clearance={session.user.clearance} />
        </Suspense>
      </div>
      {progress.authorTotals && (
        <nav className="flex gap-4 text-sm" aria-label={L.authorFilter}>
          {MATERIAL_AUTHOR_FILTERS.map((f) => (
            <Link key={f} href={href(1, f)} className={f === author ? "font-semibold underline" : "text-slate-500 hover:text-slate-800"}>
              {AUTHOR_FILTER_LABELS[f]} ({progress.authorTotals![f]})
            </Link>
          ))}
        </nav>
      )}
      {sourceKey === "talk" && <p className="text-xs text-slate-500">{L.daily}</p>}
      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
        {progress.items.map((item) => (
          <li key={item.itemKey} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="break-words text-sm font-medium">
                {sourceKey === "talk" ? <Link className="text-indigo-700 hover:underline" href={`/progress/materials/talk/${item.itemKey}`}>{item.itemTitle || item.itemKey}</Link>
                  : item.assetId || textAssetIdOfKey(item.itemKey) ? <Link className="text-indigo-700 hover:underline" href={`/assets/${item.assetId ?? textAssetIdOfKey(item.itemKey)}`}>{item.itemTitle || item.itemKey}</Link>
                  : item.articleShortId ? <Link className="text-indigo-700 hover:underline" href={`/articles/${item.articleShortId}`}>{item.itemTitle}</Link>
                    : <a className="text-indigo-700 hover:underline" href={/^https?:\/\//.test(item.itemKey) ? item.itemKey : undefined} target="_blank" rel="noreferrer">{item.itemTitle || item.itemKey}</a>}
              </div>
              <p className="mt-1 text-xs text-slate-500">{item.itemDate} · {L.clips} {item.clipCount}{!item.assetId && ` · ${L.noAssets}`}{!item.automatic && item.included && ` · ${L.manual}`}</p>
            </div>
            <MaterialProgressControls>
              <MaterialProgressButton sourceKey={sourceKey} itemKey={item.itemKey} value={!item.done} editable={editable} />
              {!item.automatic && item.included && <MaterialProgressButton sourceKey={sourceKey} itemKey={item.itemKey} field="included" value={false} label={L.exclude} editable={editable} />}
            </MaterialProgressControls>
          </li>
        ))}
        {!progress.items.length && <li className="p-6 text-center text-sm text-slate-500">{L.empty}</li>}
      </ul>
      <nav className="flex items-center justify-between text-sm">
        {progress.page > 1 ? <Link href={href(progress.page - 1)}>{L.previous}</Link> : <span />}
        <span>{progress.page} / {Math.max(1, Math.ceil(progress.total / progress.pageSize))}</span>
        {progress.page * progress.pageSize < progress.total ? <Link href={href(progress.page + 1)}>{L.next}</Link> : <span />}
      </nav>
    </div>
  );
}
