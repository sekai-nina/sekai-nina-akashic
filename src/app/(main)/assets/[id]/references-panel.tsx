"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { FileText, FolderSearch, Loader2, Scissors, Trash2, X } from "lucide-react";
import { deleteClipsAction } from "@/app/(main)/clips/actions";
import { removeAssetFromDossierAction } from "@/app/(main)/dossiers/actions";
import { MomentLink } from "@/components/moment-link";
import type { ArticleReferenceForAsset } from "@/lib/articles/asset-references";
import { ARTICLE_SOURCE_STATUS_LABELS, ASSET_KIND_LABELS, formatDate } from "@/lib/utils";

/**
 * アセット詳細の「記事での参照」「含まれているドシエ」「クリップ」(#41)。
 *
 * - 記事での参照: このアセットを出典にしている記事と、その記述 (本文で ^[n] を含む段落と、番号の無い引用)。
 *   「ここはもう記事 X に書いた」を、記事を開かずに分からせる。子アセット (ブログの写真など) に付いた
 *   出典も出し、「画像 2」のようにどの子かを付ける
 * - 含まれているドシエ: このアセットが入っているドシエ (見えるもの全部)。編集できるものは外せる
 * - クリップ: プールに入っているこのアセットの抜粋。本文上のハイライトと対になる
 */

interface ClipView {
  id: string;
  /** 子アセットのクリップ (#405) なら、その子アセット。このアセット自身のものは null */
  owner: { id: string; title: string; position: number } | null;
  note: string;
  /** 付いている素材と、動画・声のときの時刻 (秒) */
  assetId: string;
  start: number | null;
  end: number | null;
  excerpt: string;
  /** 本文上に色が付いているか (= 位置が今の本文と一致している) */
  located: boolean;
  createdAt: string;
  createdBy: string | null;
}

interface DossierView {
  id: string;
  title: string;
  /** 抜粋ごとに複数回入っていることがある */
  itemCount: number;
  canRemove: boolean;
}

interface AssetReferencesPanelProps {
  assetId: string;
  references: ArticleReferenceForAsset[];
  dossiers: DossierView[];
  clips: ClipView[];
  canEdit: boolean;
}

export function AssetReferencesPanel({ assetId, references, dossiers, clips, canEdit }: AssetReferencesPanelProps) {
  return (
    <div className="side-sec space-y-4">
      {references.length > 0 && (
        <section>
          <h2 className="label flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5" />
            記事での参照 ({references.length})
          </h2>
          <ul className="space-y-2.5">
            {references.map((r) => (
              <li key={r.article.shortId} className="text-sm">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Link
                    href={`/articles/${r.article.shortId}`}
                    className="tap min-w-0 font-medium text-indigo-700 hover:underline break-words"
                  >
                    {r.article.title || r.article.path}
                  </Link>
                  {r.sources.map((s) => (
                    <SourceMark key={s.id} source={s} />
                  ))}
                  {r.article.draft && <span className="text-[0.72rem] text-amber-700">下書き</span>}
                </div>
                {r.paragraphs.length + r.quoted.length > 0 && (
                  <ul className="mt-1 space-y-1">
                    {[...r.paragraphs, ...r.quoted].map((p, i) => (
                      <li
                        key={i}
                        className="text-xs text-slate-600 border-l-2 border-indigo-200 pl-2 whitespace-pre-wrap line-clamp-4"
                      >
                        {p}
                      </li>
                    ))}
                  </ul>
                )}
                {r.pendingExcerpts.map((e, i) => (
                  <p key={i} className="mt-1 text-xs text-slate-500 border-l-2 border-slate-200 pl-2 line-clamp-3">
                    {e}
                  </p>
                ))}
                {r.uncitedNos.length > 0 && r.quoted.length === 0 && (
                  <p className="mt-1 text-[0.72rem] text-slate-400">
                    本文にまだ {r.uncitedNos.map((no) => `^[${no}]`).join(" ")} がありません
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {dossiers.length > 0 && (
        <section>
          <h2 className="label flex items-center gap-1.5">
            <FolderSearch className="h-3.5 w-3.5" />
            含まれている企画 ({dossiers.length})
          </h2>
          <ul className="space-y-1 max-md:space-y-0">
            {dossiers.map((d) => (
              <DossierRow key={d.id} dossier={d} assetId={assetId} />
            ))}
          </ul>
        </section>
      )}

      {clips.length > 0 && (
        <section>
          <h2 className="label flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Scissors className="h-3.5 w-3.5 text-sky-600" />
              クリップ ({clips.length})
            </span>
            <Link href="/clips" className="tap text-[0.72rem] font-normal normal-case tracking-normal text-indigo-600 hover:underline">
              一覧へ →
            </Link>
          </h2>
          <ul className="space-y-2">
            {clips.map((c) => (
              <ClipRow key={c.id} clip={c} canEdit={canEdit} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** 出典の番号 (`[3]`) か状態。子アセットに付いたものは「画像 2 [3]」の形で、その子へのリンクにする */
function SourceMark({ source: { status, sourceNo, child } }: { source: ArticleReferenceForAsset["sources"][number] }) {
  const mark =
    status === "applied" && sourceNo != null ? (
      <span>[{sourceNo}]</span>
    ) : (
      <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
        {ARTICLE_SOURCE_STATUS_LABELS[status] ?? status}
      </span>
    );
  if (!child) return <span className="text-[0.72rem] text-slate-400">{mark}</span>;
  // 番号もリンクに入れる。外に出すと、スマホで広がる押せる幅のぶん離れて、次の印の番号に見える
  return (
    <Link
      href={`/assets/${child.id}`}
      title={child.title || "(無題)"}
      className="tap gap-1 whitespace-nowrap text-[0.72rem] text-slate-500 hover:text-indigo-600 hover:underline"
    >
      {ASSET_KIND_LABELS[child.kind] ?? child.kind} {child.position} {mark}
    </Link>
  );
}

function DossierRow({ dossier, assetId }: { dossier: DossierView; assetId: string }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const remove = () => {
    const note = dossier.itemCount > 1 ? `\n(抜粋として ${dossier.itemCount} 件入っています。すべて外れます)` : "";
    if (!confirm(`「${dossier.title || "(無題)"}」からこのアセットを外しますか？${note}`)) return;
    setError(null);
    startTransition(async () => {
      try {
        await removeAssetFromDossierAction(dossier.id, assetId);
      } catch (e) {
        setError(e instanceof Error ? e.message : "外せませんでした");
      }
    });
  };

  return (
    <li className="text-sm">
      <div className="flex items-center justify-between gap-2">
        <Link href={`/studio/${dossier.id}`} className="text-indigo-700 hover:underline truncate max-md:flex-1 max-md:py-3">
          {dossier.title || "(無題)"}
        </Link>
        <span className="flex items-center gap-1.5 shrink-0">
          {dossier.itemCount > 1 && (
            <span className="text-[0.72rem] text-slate-400">({dossier.itemCount} 件)</span>
          )}
          {dossier.canRemove && (
            <button
              type="button"
              onClick={remove}
              disabled={isPending}
              title="この企画から外す"
              className="max-md:-mr-3 inline-flex items-center justify-center text-slate-400 hover:text-red-600 disabled:opacity-50"
            >
              {isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3 max-md:h-4 max-md:w-4" />}
            </button>
          )}
        </span>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </li>
  );
}

function ClipRow({ clip, canEdit }: { clip: ClipView; canEdit: boolean }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const remove = () => {
    if (!confirm("このクリップを削除しますか？")) return;
    setError(null);
    startTransition(async () => {
      const result = await deleteClipsAction([clip.id]).catch(() => ({ ok: false as const, error: "削除できませんでした。もう一度押しても直らないときは、画面を読み込み直してください" }));
      if (!result.ok) {
        setError(result.error);
        return;
      }
    });
  };

  return (
    <li className="text-xs border border-sky-100 bg-sky-50/40 rounded-md px-2.5 py-2">
      {clip.owner && (
        <Link
          href={`/assets/${clip.owner.id}`}
          className="block mb-1 text-[0.72rem] text-slate-500 hover:text-indigo-600 hover:underline truncate"
        >
          <span className="tabular-nums text-slate-400 mr-1">{clip.owner.position}.</span>
          {clip.owner.title || "(無題)"}
        </Link>
      )}
      {clip.start !== null && <MomentLink assetId={clip.assetId} start={clip.start} end={clip.end} className="mb-1" />}
      {clip.excerpt && (
        <>
          <blockquote className="text-slate-700 whitespace-pre-wrap line-clamp-4">{clip.excerpt}</blockquote>
          {!clip.located && (
            <span
              className="inline-block mt-1 text-[0.72rem] px-1 rounded bg-slate-100 text-slate-500"
              title="本文内の位置が確定していないため、本文上のハイライトは出ません"
            >
              位置未確定
            </span>
          )}
        </>
      )}
      {clip.note && (
        <p className={`text-slate-600 whitespace-pre-wrap ${clip.excerpt ? "mt-1 border-t border-sky-100 pt-1" : ""}`}>
          {clip.note}
        </p>
      )}
      <div className="mt-1 flex items-center justify-between gap-2 text-[0.72rem] text-slate-400">
        <span>
          {formatDate(clip.createdAt)}
          {clip.createdBy && <> ・ {clip.createdBy}</>}
        </span>
        {canEdit && (
          <button
            type="button"
            onClick={remove}
            disabled={isPending}
            title="削除"
            className="max-md:-mr-2 inline-flex items-center justify-center gap-0.5 text-slate-400 hover:text-red-600 disabled:opacity-50"
          >
            {isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
          </button>
        )}
      </div>
      {error && <p className="mt-1 text-red-600">{error}</p>}
    </li>
  );
}
