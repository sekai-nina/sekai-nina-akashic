"use client";

import Link from "next/link";
import type { MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/video/watch";
import { watchGroup } from "@/lib/watch/groups";
import { metaText, videoHref, videoTitle, type WatchVideo } from "@/lib/watch/video";
import { requestPlay } from "../lives/play-request";
import styles from "./watch.module.css";

export function Thumb({ video: v }: { video: WatchVideo }) {
  // eslint-disable-next-line @next/next/no-img-element
  if (v.thumb) return <img src={v.thumb} alt="" loading="lazy" className={styles.thumb} />;
  return (
    <span className={cn(styles.thumb, styles.blank)} aria-hidden>
      {watchGroup(v.group)!.short}
    </span>
  );
}

/** 動画 1 本の行。押すと再生の画面へ移り、そのまま再生が始まる */
export function VideoRow({
  video: v,
  thisYear,
  withGroup,
  current,
  at = 0,
  onSelect,
}: {
  video: WatchVideo;
  thisYear: string;
  withGroup?: boolean;
  current?: boolean;
  /** 前に止めた所 (秒) */
  at?: number;
  /** 再生の画面の中で切り替える。省くとリンクとして移る */
  onSelect?: (v: WatchVideo) => void;
}) {
  const press = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!onSelect) return requestPlay();
    e.preventDefault();
    onSelect(v);
  };
  return (
    <li>
      <Link href={videoHref(v)} prefetch={false} onClick={press} aria-current={current ? "true" : undefined} className={cn(styles.row, !v.by && styles.off)}>
        <Thumb video={v} />
        <span className="min-w-0">
          <span className={styles.title}>{videoTitle(v)}</span>
          <span className={styles.meta}>
            {metaText(v, thisYear, withGroup)}
            {at > 5 && v.by === "youtube" && `　${formatTime(at)} から`}
          </span>
        </span>
      </Link>
    </li>
  );
}
