"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ProgressRow } from "@/lib/look-back/progress";
import { writesDone } from "@/lib/look-back/write";
import styles from "./look-back.module.css";

/** 前に出した表。戻ってきたときに、新しい数が届くまで出しておく */
let shown: { userId: string; rows: ProgressRow[] } | null = null;
/** 届くまで場所を取っておく行の数 */
const WAITING = 14;

/** どこまで済んだか (docs/look-back-design.md)。「続きから」を待たせないように、出たあとで取る */
export function ProgressTable({ viewpoint, canChoose, userId }: { viewpoint: { id: string; name: string } | null; canChoose: boolean; userId: string }) {
  const [rows, setRows] = useState(shown?.userId === userId ? shown.rows : null);
  const [failed, setFailed] = useState(false);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let stale = false;
    setFailed(false);
    writesDone()
      .then(() => fetch("/api/look-back/progress"))
      .then((r) => (r.ok ? (r.json() as Promise<ProgressRow[]>) : Promise.reject(new Error(String(r.status)))))
      .then((got) => {
        shown = { userId, rows: got };
        if (!stale) setRows(got);
      })
      .catch(() => !stale && setFailed(true));
    return () => {
      stale = true;
    };
  }, [turn, userId]);

  if (!rows && failed)
    return (
      <div className="empty">
        <p>数を読み込めませんでした。</p>
        <button type="button" className="btn-secondary mt-3" onClick={() => setTurn(turn + 1)}>
          もう一度読み込む
        </button>
      </div>
    );
  if (!rows)
    return (
      <ul className="animate-pulse" aria-label="数えています">
        {Array.from({ length: WAITING }, (_, i) => (
          <li key={i} className={styles.kind}>
            <span className="h-4 w-28 rounded bg-slate-200" />
            <span className={styles.bar2} />
          </li>
        ))}
      </ul>
    );
  if (rows.length === 0) return <p className="empty">見られる素材はまだありません。</p>;
  return (
    <>
      <ul>
        {rows.map((r) => {
          const done = viewpoint ? (r.done[viewpoint.id] ?? 0) : 0;
          const light = viewpoint ? (r.light[viewpoint.id] ?? 0) : r.clipped;
          const next = viewpoint && r.next[viewpoint.id];
          return (
            <li key={r.key} className={styles.kind}>
              <Link href={r.href} prefetch={false} className={styles.kindName}>
                {r.name}
              </Link>
              <span className={styles.bar2} aria-hidden>
                <i style={{ width: `${(done / r.total) * 100}%` }} />
                <i style={{ width: `${(light / r.total) * 100}%` }} />
              </span>
              <span className={styles.kindCount}>
                {viewpoint ? `済み ${done} / ${r.total}${r.unit}` : `${r.total}${r.unit}`}
              </span>
              <Link href={next || r.href} prefetch={false} className={styles.kindGo} aria-label={`${r.name} ${next ? `残り ${r.total - done}` : "一覧"}`}>
                {next ? `残り ${r.total - done}` : viewpoint ? "全部済み" : "見る"} →
              </Link>
            </li>
          );
        })}
      </ul>
      <p className={styles.legend}>
        {viewpoint && (
          <span>
            <i className={styles.legendDone} />
            クリップし切った
          </span>
        )}
        <span>
          <i className={styles.legendLight} />
          {viewpoint ? "クリップはあるが、まだ済みでない" : "クリップがある"}
        </span>
        <span>
          <i />
          まだ
        </span>
      </p>
      {!viewpoint && canChoose && <p className="meta mt-2">観点を選ぶと、クリップし切った数と残りが出ます。</p>}
      {failed && <p className="meta mt-2">新しい数を読み込めませんでした。前の数を出しています。</p>}
    </>
  );
}
