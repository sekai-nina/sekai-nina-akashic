"use client";

import { useEffect, useState } from "react";
import { DriveFrame } from "@/components/drive-frame";
import { driveHref, drivePreviewHref, type WatchVideo } from "@/lib/watch/video";
import styles from "../../watch.module.css";

/** 共有の確認をこれより待たない。分からなければ、開いているとして出す */
const WAIT_MS = 2500;

/**
 * Drive の再生。共有が閉じているファイルは埋め込むとログインを求める画面になるので、先に確かめて「Drive で開く」を出す。
 * Drive は再生の位置を外に教えないので、止めた所を自動で覚えることと、自動で次へ進むことはできない。
 * 始める時刻は渡せるので、別の時刻へ移るときは枠を作り直す (`src` だけ替えると、ブラウザの「戻る」が枠の中で止まる)
 */
export function DrivePlayer({ video, autoplay, from, wide, onClose }: { video: WatchVideo; autoplay: boolean; from: { sec: number; run: number }; wide: boolean; onClose: () => void }) {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    const timer = window.setTimeout(() => setOpen((o) => o ?? true), WAIT_MS);
    fetch(`/api/watch/${video.id}/drive-open`, { signal: stop.signal })
      .then((r) => (r.ok ? r.json() : { open: true }))
      .then((r: { open: boolean }) => setOpen(r.open))
      .catch(() => !stop.signal.aborted && setOpen(true));
    return () => {
      stop.abort();
      window.clearTimeout(timer);
    };
  }, [video.id]);

  if (open) return <DriveFrame key={from.run} src={drivePreviewHref(video.drive!, autoplay || from.run > 0, from.sec)} title={video.title} wide={wide} onClose={onClose} />;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {video.thumb && <img src={video.thumb} alt="" className={styles.poster} />}
      {open === false && (
        <div className={styles.notice}>
          <p>Drive の共有が閉じているので、ここでは再生できません。</p>
          <a href={driveHref(video.drive!)} target="_blank" rel="noopener noreferrer" className="btn">
            Drive で開く
          </a>
        </div>
      )}
    </>
  );
}
