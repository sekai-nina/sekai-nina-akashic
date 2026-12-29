"use client";

import { useState, useTransition } from "react";
import { Check, ExternalLink, Loader2, Plus, Star } from "lucide-react";
import { linkCard, LINKS_HEADING } from "@/lib/article-workflow/render";
import { updateItemAction } from "@/app/(main)/dossiers/actions";
import { ExternalImageForm } from "@/app/(main)/dossiers/[id]/external-image-form";
import { ExternalLinkForm } from "@/app/(main)/dossiers/[id]/external-link-form";
import { useStudio } from "../studio-context";
import type { MaterialSourceRef } from "./material-source";
import type { StudioMaterial } from "./materials-pane";
import { useStudioInsert } from "./use-studio-insert";

/** 記事の「サムネ」にする外部画像のキャプション (`shapeDossierMaterials` と同じ) */
const THUMB_CAPTION = "サムネ";

/**
 * 物の記事の「画像・リンク」タブ。
 * - 外部画像を足し、記事のサムネ (キャプション「サムネ」。無ければ先頭の 1 枚) を選ぶ
 * - 購入リンクを足し、記事があれば「購入リンク」の章にカードで入れる
 * 足す・直すは素材の整理と同じ部品・同じ Action
 */
export function ItemLinksTab({
  dossierId,
  dossierTitle,
  articleId,
  items,
  sources,
  editable,
}: {
  dossierId: string;
  dossierTitle: string;
  articleId: string | null;
  items: StudioMaterial[];
  sources: MaterialSourceRef[];
  editable: boolean;
}) {
  const body = useStudio()?.editor?.body ?? "";
  const insert = useStudioInsert(editable ? articleId : null, sources);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const images = items.filter((i) => i.kind === "external_image" && i.imageUrl);
  const links = items
    .filter((i) => i.kind === "external_link")
    .flatMap((i) =>
      (i.externalUrl ?? "")
        .split("\n")
        .map((u) => u.trim())
        .filter((u) => u && !u.includes("tiktok.com"))
        .map((url) => ({ id: i.id, url, caption: i.caption }))
    );
  const thumbId = [...images].reverse().find((i) => i.caption === THUMB_CAPTION)?.id ?? images[0]?.id ?? null;

  function setThumb(id: string) {
    setError(null);
    startTransition(async () => {
      try {
        // 前のサムネの印を外してから付ける (印が複数あると後ろが勝つので、見た目と食い違わないように)
        for (const img of images) {
          if (img.id !== id && img.caption === THUMB_CAPTION) await updateItemAction(img.id, form("", dossierId));
        }
        await updateItemAction(id, form(THUMB_CAPTION, dossierId));
      } catch (e) {
        setError(e instanceof Error ? e.message : "サムネを変えられませんでした");
      }
    });
  }

  return (
    <div className="space-y-4">
      {error && <p className="text-[0.72rem] text-red-700">{error}</p>}
      {insert.error && <p className="text-[0.72rem] text-red-700">{insert.error}</p>}

      <section>
        <h3 className="mb-1 text-xs font-semibold text-slate-600">画像</h3>
        <p className="mb-2 text-[0.72rem] text-slate-500">
          ★ の画像が記事のサムネ (冒頭の画像・物の一覧) になります。記事を作るときに使います
        </p>
        {images.length === 0 ? (
          <p className="text-xs text-slate-400">画像はまだありません</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {images.map((img) => (
              <li key={img.id} className="relative rounded-md border border-slate-200 bg-white p-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.imageUrl!} alt={img.caption || "画像"} className="aspect-square w-full rounded object-cover" />
                <button
                  type="button"
                  onClick={() => setThumb(img.id)}
                  disabled={!editable || pending || img.id === thumbId}
                  aria-pressed={img.id === thumbId}
                  className={
                    "mt-1 inline-flex w-full items-center justify-center gap-0.5 rounded-full px-2 py-0.5 text-[0.72rem] " +
                    (img.id === thumbId ? "bg-amber-50 text-amber-800" : "border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50")
                  }
                >
                  <Star size={10} className={img.id === thumbId ? "fill-amber-400 text-amber-500" : ""} />
                  {img.id === thumbId ? "サムネ" : "サムネにする"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {editable && (
          <div className="mt-2">
            <ExternalImageForm dossierId={dossierId} />
          </div>
        )}
      </section>

      <section className="border-t border-slate-100 pt-3">
        <h3 className="mb-1 text-xs font-semibold text-slate-600">購入リンク</h3>
        <p className="mb-2 text-[0.72rem] text-slate-500">
          記事を作るときに「購入リンク」の章のカードになります。記事があれば、ここから章に入れられます
        </p>
        {links.length === 0 ? (
          <p className="text-xs text-slate-400">リンクはまだありません</p>
        ) : (
          <ul className="space-y-1.5">
            {links.map((l) => {
              const inBody = body.includes(`url: ${l.url}`);
              const key = `link:${l.url}`;
              let host = l.url;
              try {
                host = new URL(l.url).hostname.replace(/^www\./, "");
              } catch {
                // 壊れた URL は文字のまま出す
              }
              return (
                <li key={key} className="rounded-md border border-slate-200 bg-white p-2">
                  <a href={l.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-indigo-700 hover:underline break-all">
                    {l.caption || host} <ExternalLink size={10} className="shrink-0" />
                  </a>
                  <div className="mt-1 flex justify-end">
                    {inBody ? (
                      <span className="inline-flex items-center gap-0.5 text-[0.72rem] text-emerald-700">
                        <Check size={11} /> 本文にあります
                      </span>
                    ) : articleId ? (
                      <button
                        type="button"
                        disabled={!insert.canInsertBlock}
                        onClick={() => {
                          let card: string;
                          try {
                            card = linkCard(l.url, l.caption.trim() || dossierTitle);
                          } catch {
                            setError("URL が正しくありません");
                            return;
                          }
                          insert.insertPlain({ heading: LINKS_HEADING, before: ["## 関連メディア"] }, card);
                        }}
                        className="inline-flex items-center gap-0.5 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[0.72rem] text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        {insert.pendingKey === key ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                        購入リンクの章に入れる
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {editable && (
          <div className="mt-2">
            <ExternalLinkForm dossierId={dossierId} />
          </div>
        )}
      </section>
    </div>
  );
}

function form(caption: string, dossierId: string): FormData {
  const fd = new FormData();
  fd.set("caption", caption);
  fd.set("dossierId", dossierId);
  return fd;
}
