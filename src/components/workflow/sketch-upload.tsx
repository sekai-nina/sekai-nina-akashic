"use client";

import { SketchImage } from "@/components/sketch-image";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Check, Upload } from "lucide-react";
import type { SketchCandidate } from "@/lib/meetgreet/types";
import { ownerApiPath, type WorkflowOwner } from "./owner";
import { uploadImage } from "./upload-image";

/**
 * 手元の絵をそのままスケッチにする (AI は呼ばない)。ミーグリとライブで共用。
 *
 * AI の候補と同じ一覧に入る。まだ確定が無ければサーバーがそのまま確定し、
 * もう確定した 1 枚があれば候補に足すだけなので、ここで「この絵に変える」を出す。
 */
export function SketchUpload({
  owner,
  outfitId,
  candidates,
  selectedKey,
  select,
}: {
  owner: WorkflowOwner;
  /** ライブの衣装 1 着に入れるとき */
  outfitId?: string;
  candidates: SketchCandidate[];
  selectedKey: string | null;
  select: (key: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // `pending` は後ろの refresh しか見ていないので、送っている間は別に持つ (ref-upload と同じ)
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addedKey, setAddedKey] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  const busy = uploading || pending;
  const inputRef = useRef<HTMLInputElement>(null);
  // 画面が描き直されて一覧に入ってから見せる (確定したかどうかも、サーバーの今の値で出す)
  const added = uploading ? undefined : candidates.find((c) => c.key === addedKey);
  const confirmed = !!added && added.key === selectedKey;
  const message = error
    ? error
    : uploading
      ? "アップロード中…"
      : confirmed
        ? outfitId ? "この絵に確定しました" : "この絵に確定しました。これから作る記事の、いちばん上に入ります"
        : added
          ? "候補に入れました。確定しているのは前のスケッチのままです"
          : pending
            ? "入りました。画面を更新しています…"
            : null;

  async function upload(files: File[]) {
    if (files.length === 0 || busy) return;
    if (files.length > 1) {
      setError("絵は 1 枚ずつ入れてください");
      return;
    }
    setError(null);
    setAddedKey(null);
    setUploading(true);
    const res = await uploadImage<{ key: string }>(`${ownerApiPath(owner)}/sketch-upload${outfitId ? `?outfit=${outfitId}` : ""}`, files[0]);
    if (inputRef.current) inputRef.current.value = "";
    setUploading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setAddedKey(res.key);
    startTransition(() => router.refresh());
  }

  function confirmAdded(key: string) {
    setError(null);
    startTransition(async () => {
      const res = await select(key).catch(() => ({ ok: false as const, error: "通信に失敗しました" }));
      if (!res.ok) setError(res.error);
    });
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void upload([...e.dataTransfer.files]);
      }}
      className={"rounded-md border border-dashed p-3 " + (over ? "border-slate-500 bg-slate-100" : "border-slate-300")}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label
          className={
            "inline-flex min-h-9 items-center gap-1 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-800 focus-within:ring-2 focus-within:ring-slate-400 " +
            (busy ? "opacity-50" : "cursor-pointer hover:bg-slate-50")
          }
        >
          <Upload size={14} className="shrink-0" aria-hidden />
          手元の絵をスケッチにする
          <input
            ref={inputRef}
            type="file"
            // 形式を書いておくと、iPhone は写真の HEIC を JPEG に直して渡してくれる
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => void upload([...(e.target.files ?? [])])}
            // disabled にするとキーボードの位置が飛ぶので、押しても開かないようにするだけ
            aria-disabled={busy}
            onClick={(e) => busy && e.preventDefault()}
            className="sr-only"
          />
        </label>
        <span className="text-[0.72rem] text-slate-500">
          そのまま使います。AI は使わず、費用もかかりません
          <span className="hidden sm:inline">（ここに画像を置いても入ります）</span>
        </span>
      </div>
      <div className={"flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs " + (message || added ? "mt-2" : "")}>
        {added && (
          <SketchImage
            src={added.url}
            alt="いま入れた絵"
            className="max-h-24 w-32 shrink-0 rounded border border-slate-200 bg-white object-contain"
          />
        )}
        <p role="status" className={message ? "min-w-44 flex-1 " + (error ? "text-rose-700" : confirmed ? "text-emerald-700" : "text-slate-600") : ""}>
          {confirmed && !error && <Check size={12} className="mr-1 inline" aria-hidden />}
          {message}
        </p>
        {added && !confirmed && (
          <button
            type="button"
            onClick={() => confirmAdded(added.key)}
            disabled={pending}
            className="text-slate-900 underline underline-offset-2 disabled:opacity-50"
          >
            この絵に変える
          </button>
        )}
      </div>
    </div>
  );
}
