import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cn, formatJpDate } from "@/lib/utils";
import type { BlogRow } from "@/lib/look-back/blogs";
import styles from "../look-back.module.css";

/** 1 本の行の中身。一覧 (リンク) と、読む画面の並び (ボタン) で同じ形にする */
export function BlogRowBody({ row, viewpoint, withName }: { row: BlogRow; viewpoint: { id: string; name: string } | null; withName: boolean }) {
  const marks: ReactNode[] = [
    row.clips > 0 && <span key="c" className={styles.clipMark}>クリップ {row.clips}</span>,
    row.quoted && <span key="q" className={styles.quoteMark}>記事に引用</span>,
    viewpoint && row.done[viewpoint.id] && <span key="v" className={styles.doneMark}><Check size={13} strokeWidth={3} aria-hidden />{viewpoint.name}</span>,
  ];
  return (
    <>
      <span className={cn(styles.title, row.readAt && styles.seen)}>{row.title}</span>
      <span className={styles.meta}>
        <span>{[row.date && formatJpDate(row.date), withName && row.by].filter(Boolean).join("　")}</span>
        {marks}
      </span>
      <span className={styles.end}>{row.position > 0 ? <b>途中</b> : row.readAt ? "読んだ" : ""}</span>
    </>
  );
}
