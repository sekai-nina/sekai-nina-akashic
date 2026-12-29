"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import type { WatchEpisode } from "@/lib/domain/watch-episodes";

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
  const link = "inline-flex h-11 items-center rounded-md border border-slate-600 px-4 text-sm text-slate-100 hover:bg-slate-800";
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex flex-col bg-slate-950 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
    >
      <div className="flex items-center gap-3 px-4 py-1">
        <p className="min-w-0 flex-1 truncate text-sm text-slate-200">{title}</p>
        <button ref={closeRef} type="button" onClick={onClose} className="-mr-2 h-11 shrink-0 rounded-md px-3 text-sm text-slate-100 hover:bg-slate-800">
          閉じる
        </button>
      </div>
      {/* 16:9 の枠にすると、スマホでは Drive の操作ボタン (下の音量・設定・全画面) が枠からはみ出して押せない。
          残りの高さを全部渡し、映像の置き方は Drive に任せる */}
      <iframe
        src={`${file}/preview`}
        title={title}
        allow="autoplay; fullscreen"
        allowFullScreen
        className="min-h-0 w-full flex-1 bg-black"
      />
      {/* 横向きのスマホでは高さが足りないので、映像に譲る */}
      <div className="flex justify-center gap-3 px-4 py-2 [@media(max-height:500px)]:hidden">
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
