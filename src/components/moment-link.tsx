"use client";

import Link from "next/link";
import { Play } from "lucide-react";
import { requestPlay } from "@/app/(main)/lives/play-request";
import { rangeText } from "@/lib/look-back/media-time";
import { momentHref } from "@/lib/watch/video";

/** 動画・声に付けたクリップの時刻。押すと、その時刻から見る画面へ移る */
export function MomentLink({ assetId, start, end, className }: { assetId: string; start: number; end: number | null; className?: string }) {
  return (
    <Link href={momentHref(assetId, start)} prefetch={false} onClick={requestPlay} title="この時刻から見る" className={`tap inline-flex items-center gap-1 font-bold tabular-nums text-teal-700 hover:underline ${className ?? ""}`}>
      <Play size={11} fill="currentColor" aria-hidden />
      {rangeText({ start, end })}
    </Link>
  );
}
