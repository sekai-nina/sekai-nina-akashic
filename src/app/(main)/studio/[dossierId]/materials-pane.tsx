"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ExternalLink, FileText, Image as ImageIcon, Link2, Loader2, Plus } from "lucide-react";
import { addAssetToArticleAction } from "@/app/(main)/articles/actions";
import { footnoteRefsInBody } from "@/lib/articles/footnotes";
import { ASSET_KIND_LABELS, cn } from "@/lib/utils";
import { useStudio } from "../studio-context";
import { pickMaterialSource, type MaterialSourceRef } from "./material-source";

export interface StudioMaterial {
  id: string;
  kind: "asset_ref" | "external_link" | "external_image";
  caption: string;
  note: string;
  excerpt: string;
  excerptType: string | null;
  excerptStart: number | null;
  excerptEnd: number | null;
  externalUrl: string | null;
  imageUrl: string | null;
  asset: {
    id: string;
    kind: string;
    title: string;
    date: string | null;
    thumbnailUrl: string | null;
  } | null;
}

/**
 * 作業台の左の欄。企画の素材 (アイテム) と、記事の出典との対応。
 * 記事があれば、カーソル位置に ^[n] を入れられる (出典が無ければ未反映の出典を作って番号を付ける)
 */
export function MaterialsPane({
  dossierId,
  articleId,
  items,
  sources,
  editable,
}: {
  dossierId: string;
  /** 記事がまだ無ければ null (挿入できない) */
  articleId: string | null;
  items: StudioMaterial[];
  sources: MaterialSourceRef[];
  editable: boolean;
}) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const used = new Set(footnoteRefsInBody(editor?.body ?? ""));
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const canInsert = editable && !!articleId && !!editor && !editor.saving && !editor.merging;

  function insert(item: StudioMaterial) {
    const api = studio?.apiRef.current;
    if (!api || !item.asset || !articleId) return;
    setError(null);
    const source = pickMaterialSource(item, sources);
    if (source?.sourceNo != null) {
      api.insertAtCursor(`^[${source.sourceNo}]`);
      studio?.showPane("body");
      return;
    }
    if (source) {
      api.numberSource(source.id);
      studio?.showPane("body");
      return;
    }
    // 出典がまだ無い。未反映の出典を作り、番号を付けて入れる (保存で反映済みになる)
    setPendingId(item.id);
    const asset = item.asset;
    startTransition(async () => {
      try {
        const created = await addAssetToArticleAction(articleId, asset.id, {
          label: item.caption || asset.title,
          excerpt: item.excerpt || undefined,
          excerptType: item.excerptType ?? undefined,
          excerptStart: item.excerptStart ?? undefined,
          excerptEnd: item.excerptEnd ?? undefined,
        });
        studio?.apiRef.current?.numberSource(created.id);
        studio?.showPane("body");
      } catch (e) {
        setError(e instanceof Error ? e.message : "出典にできませんでした");
      } finally {
        setPendingId(null);
      }
    });
  }

  return (
    <div className="space-y-2 pb-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-semibold text-slate-500">企画の素材 {items.length}</h2>
        <Link href={`/dossiers/${dossierId}`} className="text-[11px] text-slate-500 hover:underline">
          並べ替え・メモは企画で →
        </Link>
      </div>
      {!articleId && items.length > 0 && (
        <p className="text-[11px] text-slate-500">記事を作ると、ここから本文に ^[n] を入れられます</p>
      )}
      {articleId && editor?.merging && (
        <p className="text-[11px] text-indigo-700">AI の差し込み中は挿入できません（保存か取り消しの後で）</p>
      )}
      {error && <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">{error}</p>}
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center text-xs text-slate-500">
          素材はまだありません。
          <Link href="/search" className="block mt-1 text-indigo-600 hover:underline">
            検索ページで探して企画に入れる →
          </Link>
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const source = item.asset ? pickMaterialSource(item, sources) : null;
            const no = source ? source.sourceNo ?? editor?.numbered[source.id] ?? null : null;
            const inBody = no != null && used.has(no);
            return (
              <li key={item.id} className="rounded-lg border border-slate-200 bg-white p-2 text-xs">
                <div className="flex gap-2">
                  {(item.asset?.thumbnailUrl || item.imageUrl) && (
                    // eslint-disable-next-line @next/next/no-img-element -- R2 のサムネイル。最適化の中継を通さない
                    <img
                      src={item.asset?.thumbnailUrl ?? item.imageUrl ?? ""}
                      alt=""
                      loading="lazy"
                      className="h-12 w-12 shrink-0 rounded object-cover bg-slate-100"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 text-[10px] text-slate-400">
                      {item.kind === "external_link" ? <Link2 size={10} /> : item.kind === "external_image" ? <ImageIcon size={10} /> : <FileText size={10} />}
                      <span>
                        {item.asset
                          ? `${ASSET_KIND_LABELS[item.asset.kind as keyof typeof ASSET_KIND_LABELS] ?? item.asset.kind}${item.asset.date ? ` · ${item.asset.date.slice(0, 10)}` : ""}`
                          : item.kind === "external_link"
                            ? "外部リンク"
                            : "外部画像"}
                      </span>
                    </div>
                    <div className="font-medium text-slate-800 line-clamp-2 break-all">
                      {item.asset ? (
                        <Link href={`/assets/${item.asset.id}`} target="_blank" className="hover:underline">
                          {item.caption || item.asset.title || "(無題)"}
                        </Link>
                      ) : item.externalUrl ? (
                        <a href={item.externalUrl} target="_blank" rel="noreferrer" className="hover:underline inline-flex items-center gap-0.5">
                          {item.caption || item.externalUrl}
                          <ExternalLink size={10} />
                        </a>
                      ) : (
                        item.caption || "(無題)"
                      )}
                    </div>
                  </div>
                </div>
                {item.excerpt && (
                  <p className="mt-1 border-l-2 border-slate-200 pl-1.5 text-slate-600 line-clamp-4 whitespace-pre-wrap">{item.excerpt}</p>
                )}
                {item.note && <p className="mt-1 text-slate-500 line-clamp-3 whitespace-pre-wrap">メモ: {item.note}</p>}
                {articleId && item.asset && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {no != null ? (
                      <span className={cn("rounded px-1.5 py-0.5 text-[10px]", inBody ? "bg-indigo-50 text-indigo-700" : "bg-orange-50 text-orange-700")}>
                        ^[{no}] {inBody ? "本文で使用" : "本文で未使用"}
                      </span>
                    ) : source ? (
                      <span className="rounded px-1.5 py-0.5 text-[10px] bg-amber-50 text-amber-800">未反映の出典</span>
                    ) : (
                      <span className="rounded px-1.5 py-0.5 text-[10px] bg-slate-100 text-slate-500">出典なし</span>
                    )}
                    {editable && (
                      <button
                        type="button"
                        disabled={!canInsert || pendingId !== null}
                        onClick={() => insert(item)}
                        className="ml-auto inline-flex items-center gap-0.5 rounded border border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {pendingId === item.id ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                        {no != null ? `^[${no}] を挿入` : source ? "番号を付けて挿入" : "出典にして挿入"}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
