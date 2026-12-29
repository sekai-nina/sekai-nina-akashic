"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import type { WatchEpisode } from "@/lib/domain/watch-episodes";
import { cn } from "@/lib/utils";

/**
 * 横向きのスマホ。題と下のボタンを出さず、高さを全部映像に渡す。
 * それでも iOS のシミュレーターでは、横向きだと Drive が操作ボタンの下の暗い幕を出したままにする (枠を大きく作って縮めても同じ)
 */
const LOW = {
  row: "[@media(max-height:500px)]:flex-row-reverse",
  top: "[@media(max-height:500px)]:items-start",
  hide: "[@media(max-height:500px)]:hidden",
};

/**
 * 番組の再生画面。Drive の再生画面をそのまま埋め込むので、動画は Google からブラウザへ直接届く (Vercel を通らない)。
 * Drive は再生の位置を外に教えないので、続きからの再生はできない。
 */
export function WatchPlayer({ episode, onClose }: { episode: WatchEpisode; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const title = `${episode.show} ${episode.episode} 回 ${episode.subtitle}`;
  const file = `https://drive.google.com/file/d/${encodeURIComponent(episode.driveFileId)}`;
  const link = "inline-flex h-11 items-center rounded-full border border-white/35 px-4 text-sm text-slate-100 hover:bg-white/10";
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className={cn(
        "fixed inset-0 z-50 flex flex-col bg-[#14211f] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]",
        LOW.row
      )}
    >
      <div className={cn("flex items-center gap-3 px-4 py-1", LOW.top)}>
        <p className={cn("line-clamp-1 min-w-0 flex-1 text-sm text-slate-200", LOW.hide)}>{title}</p>
        <button ref={closeRef} type="button" onClick={onClose} className="-mr-2 h-11 shrink-0 rounded-full px-3 text-sm text-slate-100 hover:bg-white/10">
          閉じる
        </button>
      </div>
      {/* 16:9 の枠にすると、スマホでは Drive の操作ボタン (下の音量・設定) が枠からはみ出して押せない。
          残りの高さを全部渡し、映像の置き方は Drive に任せる */}
      <iframe
        src={`${file}/preview`}
        title={title}
        allow="autoplay; fullscreen"
        allowFullScreen
        className="min-h-0 w-full min-w-0 flex-1 bg-black"
      />
      <div className={cn("flex justify-center gap-3 px-4 py-2", LOW.hide)}>
        <Link href={`/assets/${episode.assetId}`} replace className={link}>
          素材の詳細
        </Link>
        <a href={`${file}/view`} target="_blank" rel="noopener noreferrer" className={link}>
          Drive で開く
        </a>
      </div>
    </div>,
    document.body
  );
}
