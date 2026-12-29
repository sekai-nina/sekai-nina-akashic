"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Check, Hammer, Loader2 } from "lucide-react";
import { addAssetToDossierAction } from "@/app/(main)/dossiers/actions";
import { studioHref, useLastStudio } from "@/components/last-studio-store";
import { cn } from "@/lib/utils";

/**
 * 「作業台に送る」。最後に開いた記事の作業台 (`/studio/[dossierId]`) の企画に、このアセットを素材として入れる。
 * 一度も作業台を開いていない端末では出さない。入れたあとは作業台へのリンクを出す
 */
export function SendToStudio({
  assetId,
  caption,
  variant = "icon",
  className,
  quiet = false,
}: {
  assetId: string;
  /** 素材のキャプション (通常はアセットの題) */
  caption?: string;
  /** icon: 小さな丸ボタン (検索結果のカード) / button: 文字つき (アセット詳細) */
  variant?: "icon" | "button";
  className?: string;
  /** 主なボタンが隣にあるときは白い丸にする */
  quiet?: boolean;
}) {
  const studio = useLastStudio();
  const [state, setState] = useState<{ sentTo: string } | { error: string } | null>(null);
  const [pending, startTransition] = useTransition();
  if (!studio) return null;
  const target = studio;
  const sent = state && "sentTo" in state && state.sentTo === target.dossierId;

  function send() {
    setState(null);
    startTransition(async () => {
      try {
        await addAssetToDossierAction(target.dossierId, assetId, { caption });
        setState({ sentTo: target.dossierId });
      } catch (e) {
        setState({ error: e instanceof Error ? e.message : "送れませんでした" });
      }
    });
  }

  const label = `作業台「${target.title}」に送る`;
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <button
        type="button"
        onClick={send}
        disabled={pending || !!sent}
        title={label}
        aria-label={label}
        className={cn(
          variant === "icon" && "inline-flex items-center justify-center gap-1 border disabled:opacity-70",
          variant === "icon"
            ? "tap-out max-md:m-2 h-7 w-7 rounded-full bg-white/95 border-slate-200 text-indigo-700 shadow-sm hover:bg-indigo-50"
            : quiet ? "chip max-w-full" : "btn max-w-full"
        )}
      >
        {pending ? <Loader2 size={13} className="animate-spin" /> : sent ? <Check size={13} /> : <Hammer size={13} />}
        {variant === "button" && (sent ? (
          <span>送りました</span>
        ) : (
          <span className="flex min-w-0">
            作業台「<span className="max-w-[8em] truncate">{target.title}</span>」に送る
          </span>
        ))}
      </button>
      {sent && (
        <Link href={studioHref(target)} className="tap text-[0.72rem] text-indigo-700 underline whitespace-nowrap">
          作業台を開く
        </Link>
      )}
      {state && "error" in state && <span className="text-[0.72rem] text-red-600">{state.error}</span>}
    </span>
  );
}
