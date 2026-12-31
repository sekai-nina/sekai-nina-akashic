"use client";

import { useEffect, useRef } from "react";
import { loadYouTube, YT_STATE, type YTPlayer } from "@/components/youtube-api";
import { rememberWatched, watchedAt } from "../../last-watched";

/** 止めた所を控える間隔 */
const SAVE_MS = 5000;
/** 残りがこれより短い所で止めたら、見終わったとみなして次は頭から */
const NEARLY_DONE_SEC = 10;

/**
 * YouTube の再生。前に止めた所から始め、終わったら知らせる。
 * 動画が替わっても再生画面は作り直さない (作り直すと、スマホでは自動で始まらない)
 */
export function YouTubePlayer({ assetId, videoId, autoplay, onEnded, onFailed }: { assetId: string; videoId: string; autoplay: boolean; onEnded: () => void; onFailed: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const ready = useRef(false);
  /** 再生画面に入っている動画 */
  const loaded = useRef("");
  /** その動画が動き始めた。切り替えた直後の位置は、まだ前の動画のもの */
  const moving = useRef(false);
  const now = useRef({ assetId, videoId, onEnded, onFailed });
  useEffect(() => {
    now.current = { assetId, videoId, onEnded, onFailed };
  });

  useEffect(() => {
    let cancelled = false;
    const mount = document.createElement("div");
    box.current?.appendChild(mount);
    const save = () => {
      const { assetId: id, videoId: v } = now.current;
      const p = ready.current && moving.current && loaded.current === v ? player.current : null;
      const at = p?.getCurrentTime();
      if (p && at) rememberWatched(id, at > p.getDuration() - NEARLY_DONE_SEC ? 0 : at);
    };
    /** 知らせが今の動画のものか。切り替えたあとに、前の動画の「終わった」「再生できない」が遅れて届くことがある */
    const isNow = () => {
      const id = player.current?.getVideoData?.().video_id;
      return !id || id === now.current.videoId;
    };
    const start = now.current;
    loadYouTube()
      .then((YT) => {
        if (cancelled) return;
        loaded.current = start.videoId;
        player.current = new YT.Player(mount, {
          videoId: start.videoId,
          host: "https://www.youtube-nocookie.com",
          width: "100%",
          height: "100%",
          playerVars: { playsinline: 1, rel: 0, autoplay: autoplay ? 1 : 0, start: watchedAt(start.assetId) || undefined },
          events: {
            onReady: () => {
              ready.current = true;
              // 読み込んでいる間に、別の動画へ移っていた
              const { assetId: id, videoId: v } = now.current;
              if (v !== loaded.current) load(v, id);
            },
            onStateChange: (e: { data: number }) => {
              if (!isNow()) return;
              if (e.data === YT_STATE.playing) moving.current = true;
              if (e.data === YT_STATE.paused) save();
              if (e.data !== YT_STATE.ended) return;
              rememberWatched(now.current.assetId, 0);
              now.current.onEnded();
            },
            onError: () => isNow() && now.current.onFailed(),
          },
        });
      })
      .catch(() => !cancelled && now.current.onFailed());
    const load = (v: string, id: string) => {
      loaded.current = v;
      moving.current = false;
      player.current?.loadVideoById({ videoId: v, startSeconds: watchedAt(id) });
    };
    const timer = window.setInterval(save, SAVE_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      save();
      ready.current = false;
      player.current?.destroy();
      player.current = null;
      mount.remove();
    };
    // 最初の 1 回だけ作る。動画の入れ替えは下の effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready.current || loaded.current === videoId) return;
    loaded.current = videoId;
    moving.current = false;
    player.current?.loadVideoById({ videoId, startSeconds: watchedAt(assetId) });
  }, [assetId, videoId]);

  return <div ref={box} className="absolute inset-0 [&_iframe]:h-full [&_iframe]:w-full" />;
}
