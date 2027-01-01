"use client";

import Link from "next/link";
import { useMemo } from "react";
import { moreReadHref, type MoreKind, type MoreRow } from "@/lib/look-back/more";
import { write } from "@/lib/look-back/write";
import { cn, formatJpDate } from "@/lib/utils";
import { DoneCircle, type useListMarks } from "../list-marks";
import styles from "../look-back.module.css";
import { useReads, withDone } from "../read-store";

/** この画面を開いてから付けた印を重ねる */
export function useMoreRows(saved: MoreRow[]): MoreRow[] {
  const { marks } = useReads();
  return useMemo(() => withDone(saved, marks), [saved, marks]);
}

export function MoreRowBody({ row }: { row: MoreRow }) {
  return (
    <>
      <span className={styles.title}>{row.title}</span>
      <span className={styles.meta}>
        {row.date && <span>{formatJpDate(row.date)}</span>}
        {row.voice && <span>声</span>}
        {row.photos > 0 && <span>写真 {row.photos}</span>}
        {row.videos > 0 && <span>動画 {row.videos}</span>}
        {row.clips > 0 && <span className={styles.clipMark}>クリップ {row.clips}</span>}
      </span>
    </>
  );
}

/** 1 件ずつの行。観点を選んでいて、印を付けられる人には、右に丸を出す */
export function MoreRows({ kind, rows, viewpoint, mark }: { kind: MoreKind; rows: MoreRow[]; viewpoint: string | null; mark: ReturnType<typeof useListMarks>["mark"] | null }) {
  const circles = !!viewpoint && !!mark;
  return (
    <ul>
      {rows.map((r) => (
        <li key={r.key} className={cn(circles && styles.marked)}>
          <Link href={moreReadHref(kind.key, r.key)} prefetch={false} className={styles.row} data-scroll-key={r.key}>
            <MoreRowBody row={r} />
          </Link>
          {circles && (
            <DoneCircle title={r.title} done={!!r.done[viewpoint]} onToggle={(done) => mark(r.key, r.title, done, (viewpointId) => write({ kind: "mark", sourceKey: kind.key, itemKey: r.key, done, viewpointId }))} />
          )}
        </li>
      ))}
    </ul>
  );
}
