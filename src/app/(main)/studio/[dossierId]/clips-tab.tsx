"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { FolderInput, Loader2, Plus } from "lucide-react";
import { moveClipsAction } from "@/app/(main)/clips/actions";
import { FoldingMaterial, ImageStrip, ZoomImage } from "@/components/material-preview";
import { ASSET_KIND_LABELS, cn } from "@/lib/utils";
import { studioClipsAction, type StudioClipCard } from "./actions";
import type { StudioInsert } from "./materials-pane";

/**
 * 作業台のクリップタブ。記事未定の抜粋 (クリップのプール) を見て、この企画に移す。
 * 記事があれば「移して本文に」で、移したうえで本文のカーソル位置に ^[n] を入れる
 */
export function ClipsTab({
  dossierId,
  articleId,
  editable,
  insert,
  load = studioClipsAction,
}: {
  dossierId: string;
  articleId: string | null;
  editable: boolean;
  insert: StudioInsert;
  load?: typeof studioClipsAction;
}) {
  const [clips, setClips] = useState<StudioClipCard[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [mineOnly, setMineOnly] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [, startMove] = useTransition();

  useEffect(() => {
    let cancelled = false;
    load()
      .then((res) => {
        if (cancelled) return;
        setClips(res.clips);
        setHasMore(res.hasMore);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "クリップを読めませんでした"));
    return () => {
      cancelled = true;
    };
    // 開いたときに 1 回だけ引く
  }, []);

  function move(card: StudioClipCard, thenInsert: boolean) {
    setMoving(card.id);
    setError(null);
    startMove(async () => {
      try {
        const res = await moveClipsAction(card.memberIds, { kind: "dossier", dossierId });
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setClips((prev) => prev?.filter((c) => c.id !== card.id) ?? prev);
        if (thenInsert && card.asset) {
          insert.insert({ key: `c:${card.id}`, assetId: card.asset.id, label: card.asset.title, excerpt: card.excerpt });
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "移せませんでした");
      } finally {
        setMoving(null);
      }
    });
  }

  if (!clips) {
    return error ? (
      <p className="text-[0.72rem] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">{error}</p>
    ) : (
      <p className="text-xs text-slate-400 flex items-center gap-1">
        <Loader2 size={12} className="animate-spin" /> 読み込み中…
      </p>
    );
  }
  const shown = mineOnly ? clips.filter((c) => c.mine) : clips;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-[0.72rem] text-slate-500">
        <label className="inline-flex items-center gap-1">
          <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />
          自分のだけ
        </label>
        <Link href="/clips" target="_blank" className="hover:underline">
          クリップ一覧 →
        </Link>
      </div>
      {error && <p className="text-[0.72rem] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">{error}</p>}
      {hasMore && <p className="text-[0.72rem] text-amber-700">古いクリップは出していません (一覧で振り分けてください)</p>}
      {shown.length === 0 ? (
        <p className="text-xs text-slate-400">クリップはありません</p>
      ) : (
        <ul className="space-y-2">
          {shown.map((c) => (
            <li key={c.id} className="rounded-lg border border-slate-200 bg-white p-2 text-xs">
              {c.asset && (
                <div className="text-[0.72rem] text-slate-400">
                  {ASSET_KIND_LABELS[c.asset.kind] ?? c.asset.kind}
                  {c.asset.date ? ` · ${c.asset.date.slice(0, 10)}` : ""}
                  {!c.mine && c.createdBy ? ` · ${c.createdBy}` : ""}
                </div>
              )}
              {c.asset ? (
                <Link href={`/assets/${c.asset.id}`} target="_blank" className="font-medium text-slate-800 line-clamp-1 hover:underline">
                  {c.asset.title}
                </Link>
              ) : (
                <span className="text-slate-400">(見えないアセット)</span>
              )}
              {c.images.length > 1 ? (
                <ImageStrip images={c.images} alt={c.asset?.title ?? ""} />
              ) : (
                c.images[0] && (
                  <div className="mt-1">
                    <ZoomImage src={c.images[0].src} fullSrc={c.images[0].fullSrc} alt={c.asset?.title ?? ""} className="h-28" />
                  </div>
                )
              )}
              {c.time && <p className="mt-1 text-xs font-bold tabular-nums text-teal-700">{c.time}</p>}
              <FoldingMaterial assetId={c.asset?.id ?? null} preview={c.preview} excerpt={c.excerpt} note={c.note} dense />
              {editable && c.asset && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={moving !== null}
                    onClick={() => move(c, false)}
                    className="inline-flex items-center gap-0.5 rounded-full border border-slate-300 px-2 py-0.5 text-[0.72rem] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {moving === c.id ? <Loader2 size={10} className="animate-spin" /> : <FolderInput size={10} />}
                    素材に移す
                  </button>
                  {(articleId || insert.unsaved) && (
                    <button
                      type="button"
                      disabled={moving !== null || !insert.canInsert}
                      onClick={() => move(c, true)}
                      className={cn(
                        "ml-auto inline-flex items-center gap-0.5 rounded-full border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[0.72rem] text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                      )}
                    >
                      <Plus size={10} /> 移して本文に ^[n]
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
