"use client";

import { useEffect, useRef, useState, useTransition, type RefObject } from "react";
import { Check, ImagePlus, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ImageChoice } from "@/lib/domain/article-images";
import { imageChoicesAction, placeAssetImageAction } from "./image-actions";
import type { ImageJob } from "./image-cards";
import { imageJobOf } from "./image-upload";
import type { MarkdownEditorHandle } from "./markdown-editor";

/** 本文に画像を入れるボタン。押すと「端末から」「素材から」を選ぶ窓が開く */
export function ImageButton({
  editor,
  dossierId = null,
  disabled,
  onInsert,
}: {
  editor: RefObject<MarkdownEditorHandle | null>;
  /** この企画の素材を初めに並べる */
  dossierId?: string | null;
  disabled?: boolean;
  /** 入れる直前 (プレビューを出していたら編集に戻す) */
  onInsert?: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<"device" | "asset">("device");

  useEffect(() => {
    if (open) dialogRef.current?.showModal();
  }, [open]);

  function insert(jobs: ImageJob[]) {
    dialogRef.current?.close();
    if (!jobs.length) return;
    onInsert?.();
    editor.current?.addImages(jobs);
    // PC では、そのまま続きを書ける。スマホではキーボードが出て画像が隠れるので、移さない
    if (matchMedia("(pointer: fine)").matches) editor.current?.focus();
  }

  return (
    <>
      <button type="button" disabled={disabled} onClick={() => setOpen(true)} className="btn !min-h-9 !px-4 !py-1 pointer-coarse:!min-h-11 disabled:opacity-50">
        <ImagePlus size={16} aria-hidden /> 画像
      </button>
      {open && (
        <dialog
          ref={dialogRef}
          aria-label="画像を入れる"
          onClose={() => setOpen(false)}
          onClick={(e) => e.target === e.currentTarget && dialogRef.current?.close()}
          className="m-auto max-h-[86dvh] w-[min(620px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl bg-[var(--surface-solid)] p-0 text-[var(--text)] shadow-xl backdrop:bg-[#2d4a52]/45 open:flex max-md:mx-0 max-md:mb-0 max-md:w-full max-md:max-w-none max-md:rounded-b-none"
        >
          <div className="flex items-center justify-between pl-5 pr-1.5 pt-1.5 font-bold">
            画像を入れる
            <button type="button" onClick={() => dialogRef.current?.close()} aria-label="閉じる" className="grid h-11 w-11 place-items-center rounded-full text-slate-600">
              <X size={18} aria-hidden />
            </button>
          </div>
          <div className="tab-row mx-5" role="tablist">
            {(
              [
                ["device", "端末から"],
                ["asset", "素材から"],
              ] as const
            ).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={from === key} onClick={() => setFrom(key)} className="tab">
                {label}
              </button>
            ))}
          </div>
          {from === "device" ? <FromDevice onPick={(files) => insert(files.map(imageJobOf))} /> : <FromAssets dossierId={dossierId} onPick={insert} />}
        </dialog>
      )}
    </>
  );
}

function FromDevice({ onPick }: { onPick: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="px-5 pb-6 pt-4">
      <div className="grid place-items-center gap-3 rounded-lg border-2 border-dashed border-slate-300 bg-white px-4 py-8 text-center">
        <button type="button" onClick={() => input.current?.click()} className="btn">
          写真を選ぶ
        </button>
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          hidden
          aria-label="写真を選ぶ"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            onPick(files);
          }}
        />
        <p className="hidden text-sm text-slate-600 md:block">本文への貼り付け・ドラッグでも入ります</p>
      </div>
      <PublicNote />
    </div>
  );
}

function PublicNote() {
  return <p className="mt-3 text-xs text-slate-600">入れた画像は、公開する前でも、URL を知っている人は見られます</p>;
}

function FromAssets({ dossierId, onPick }: { dossierId: string | null; onPick: (jobs: ImageJob[]) => void }) {
  const [q, setQ] = useState("");
  const [shown, setShown] = useState<{ q: string; page: number; items: ImageChoice[]; hasMore: boolean } | null>(null);
  const [picked, setPicked] = useState<ImageChoice[]>([]);
  const [error, setError] = useState(false);
  const [loading, startLoading] = useTransition();
  const asked = useRef(0);

  function load(query: string, page: number) {
    const turn = ++asked.current;
    startLoading(async () => {
      try {
        const r = await imageChoicesAction(dossierId, query, page);
        if (turn !== asked.current) return;
        setError(false);
        setShown((prev) => {
          const before = page > 1 && prev ? prev.items : [];
          return { q: query, page, hasMore: r.hasMore, items: [...before, ...r.items.filter((i) => !before.some((b) => b.assetId === i.assetId))] };
        });
      } catch (e) {
        console.error("[image-button]", e);
        if (turn === asked.current) setError(true);
      }
    });
  }
  // 窓を開いたときに 1 回。企画の素材が初めから並ぶ
  useEffect(() => {
    if (dossierId) load("", 1);
  }, []);

  const toggle = (item: ImageChoice) => setPicked((prev) => (prev.some((p) => p.assetId === item.assetId) ? prev.filter((p) => p.assetId !== item.assetId) : [...prev, item]));

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-4">
        <div className="flex gap-2">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              load(q.trim(), 1);
            }}
            placeholder="素材を探す"
            aria-label="素材を探す"
            className="input min-w-0 flex-1"
          />
          <button type="button" onClick={() => load(q.trim(), 1)} disabled={loading || (!q.trim() && !dossierId)} className="btn-secondary shrink-0">
            {loading ? <Loader2 size={16} className="animate-spin" aria-label="探しています" /> : "探す"}
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            素材を読み込めませんでした。もう一度「探す」を押してください
          </p>
        )}
        <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {shown?.items.map((item) => {
            const on = picked.findIndex((p) => p.assetId === item.assetId);
            return (
              <li key={item.assetId}>
                <button
                  type="button"
                  aria-pressed={on !== -1}
                  disabled={!!item.refusal}
                  onClick={() => toggle(item)}
                  className={cn("relative block w-full rounded-lg text-left", on !== -1 ? "bg-teal-50 outline-4 outline-teal-700" : "disabled:cursor-default")}
                >
                  {item.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- R2 / Drive のサムネイル。最適化の中継を通さない
                    <img src={item.thumbnailUrl} alt="" loading="lazy" className={cn("aspect-[3/2] w-full rounded-lg bg-slate-100 object-cover", item.refusal && "opacity-40")} />
                  ) : (
                    <span className="grid aspect-[3/2] w-full place-items-center rounded-lg bg-slate-100 text-xs text-slate-500">絵がありません</span>
                  )}
                  {on !== -1 && (
                    <span className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-teal-700 text-white ring-2 ring-white">
                      <Check size={14} aria-hidden />
                    </span>
                  )}
                  <span className="line-clamp-2 break-all px-1 pt-1 text-xs font-semibold">{item.title || "(無題)"}</span>
                  <span className={cn("block px-1 pb-1 text-xs", item.refusal ? "text-red-700" : "text-slate-600")}>{item.refusal ?? item.date ?? ""}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {shown && !loading && !shown.items.length && <p className="mt-4 text-sm text-slate-600">{shown.q ? "見つかりませんでした" : "企画に画像の素材がありません。言葉で探せます"}</p>}
        {shown?.hasMore && (
          <button type="button" onClick={() => load(shown.q, shown.page + 1)} disabled={loading} className="btn-secondary mt-4 w-full">
            {loading ? "読み込み中…" : "もっと見る"}
          </button>
        )}
      </div>
      <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-5 pb-[calc(0.8rem+env(safe-area-inset-bottom))] pt-3">
        <button
          type="button"
          disabled={!picked.length}
          onClick={() => onPick(picked.map((p) => ({ name: p.title || "素材", preview: p.thumbnailUrl, run: () => placeAssetImageAction(p.assetId) })))}
          className="btn disabled:opacity-50"
        >
          {picked.length ? `${picked.length} 枚を入れる` : "画像を選んでください"}
        </button>
      </div>
    </>
  );
}
