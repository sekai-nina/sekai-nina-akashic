"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { NEARLY_DONE_SEC, placeOf, type PlayerHandle, type PlayerProps } from "./handle";

const SAVE_MS = 5000;

/** R2 の再生用コピー。URL は期限つきなので、開いたときに取る。切れたら 1 度だけ取り直して、同じ所から続ける */
export function FilePlayer({ assetId, poster, autoplay, startAt, onAt, onEnded, onFailed, handle }: PlayerProps & { poster: string | null; handle: RefObject<PlayerHandle | null> }) {
  const video = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  /** 長さが分かったら移る所 */
  const want = useRef(0);
  const retried = useRef(false);
  const saved = useRef(0);
  const now = useRef({ startAt, onAt, onFailed });
  now.current = { startAt, onAt, onFailed };

  const load = useRef(async (_play: boolean) => {});
  load.current = async (play) => {
    const got = await fetch(`/api/watch/${assetId}/file`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!video.current) return;
    if (!got?.url) return now.current.onFailed();
    playNext.current = play;
    setSrc(got.url);
  };
  const playNext = useRef(autoplay);
  const save = () => {
    const v = video.current;
    if (v && v.readyState >= 1 && v.currentTime > 0) now.current.onAt(assetId, placeOf(v.currentTime, v.duration));
  };

  useEffect(() => {
    want.current = now.current.startAt(assetId);
    void load.current(autoplay);
    const mine: PlayerHandle = {
      time: () => (!video.current ? null : video.current.readyState >= 1 ? video.current.currentTime : want.current),
      nearlyDone: () => !!video.current && video.current.readyState >= 1 && video.current.currentTime > video.current.duration - NEARLY_DONE_SEC,
      seek: (sec) => {
        const v = video.current;
        if (!v) return;
        want.current = sec;
        if (v.readyState >= 1) v.currentTime = sec;
        void v.play().catch(() => {});
      },
    };
    handle.current = mine;
    return () => {
      if (handle.current === mine) handle.current = null;
    };
    // 動画が替わるときは、親が作り直す
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <video
      ref={video}
      src={src ?? undefined}
      poster={poster ?? undefined}
      controls
      playsInline
      preload="metadata"
      className="absolute inset-0 h-full w-full"
      onLoadedMetadata={(e) => {
        if (want.current > 0) e.currentTarget.currentTime = want.current;
        if (playNext.current) void e.currentTarget.play().catch(() => {});
      }}
      onPlaying={() => (retried.current = false)}
      onPause={save}
      onTimeUpdate={() => {
        if (Date.now() - saved.current < SAVE_MS) return;
        saved.current = Date.now();
        save();
      }}
      onEnded={onEnded}
      onError={(e) => {
        if (!src) return;
        if (retried.current) return onFailed();
        retried.current = true;
        want.current = e.currentTarget.currentTime || want.current;
        void load.current(true);
      }}
    />
  );
}
