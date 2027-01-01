"use client";

import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/video/watch";
import { watchGroup } from "@/lib/watch/groups";
import type { VideoMark } from "@/lib/watch/marks";
import { metaText, videoHref, videoTitle, type WatchVideo } from "@/lib/watch/video";
import { requestPlay } from "../lives/play-request";
import look from "../look-back/look-back.module.css";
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

/** 見た・途中・クリップの数・今の観点の印。何も無ければ行を足さない */
export function VideoMarks({ mark: m, viewpoint }: { mark: VideoMark; viewpoint: { id: string; name: string } | null }) {
  const done = viewpoint && m.done[viewpoint.id];
  if (!m.position && !m.readAt && !m.clips && !done) return null;
  return (
    <span className={styles.marks}>
      {m.position > 0 ? <b className={styles.partway}>{m.cut && `${m.cut} `}
          {formatTime(m.position)} まで見た</b> : m.readAt && <span>見た</span>}
      {m.clips > 0 && <b>クリップ {m.clips}</b>}
      {done && <b>✓ {viewpoint.name}</b>}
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
  mark,
  viewpoint,
  via,
  onSelect,
  end,
}: {
  video: WatchVideo;
  thisYear: string;
  withGroup?: boolean;
  current?: boolean;
  /** 前に止めた所 (秒) */
  at?: number;
  /** 見た・クリップ・観点の印。省くと出さない (入口の画面) */
  mark?: VideoMark;
  viewpoint?: { id: string; name: string } | null;
  /** 開いた先でも同じ並びで続けるための絞り込み */
  via?: string;
  /** 再生の画面の中で切り替える。省くとリンクとして移る */
  onSelect?: (v: WatchVideo) => void;
  /** 行の右に置くもの (「クリップし切った」の丸) */
  end?: ReactNode;
}) {
  const press = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!onSelect) return requestPlay();
    e.preventDefault();
    onSelect(v);
  };
  return (
    <li className={end ? look.marked : undefined}>
      <Link href={videoHref(v, via)} prefetch={false} onClick={press} aria-current={current ? "true" : undefined} className={cn(styles.row, !v.by && styles.off)}>
        <Thumb video={v} />
        <span className="min-w-0">
          <span className={cn(styles.title, mark?.readAt && styles.seen)}>{videoTitle(v)}</span>
          <span className={styles.meta}>
            {metaText(v, thisYear, withGroup)}
            {at > 5 && `　${formatTime(at)} から`}
          </span>
          {mark && <VideoMarks mark={mark} viewpoint={viewpoint ?? null} />}
        </span>
      </Link>
      {end}
    </li>
  );
}
