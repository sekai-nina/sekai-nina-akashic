/** YouTube の IFrame API。動画のページと作業台の「動画を見る」が使う */
export interface YTPlayer {
  getCurrentTime(): number;
  getDuration(): number;
  seekTo(sec: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  loadVideoById(opts: { videoId: string; startSeconds?: number }): void;
  getVideoData?(): { video_id?: string };
  destroy(): void;
}
interface YTNamespace {
  Player: new (el: HTMLElement, opts: Record<string, unknown>) => YTPlayer;
}

/** `onStateChange` の値 */
export const YT_STATE = { ended: 0, playing: 1, paused: 2 } as const;

let ytReady: Promise<YTNamespace> | null = null;
/** 1 回だけ読む */
export function loadYouTube(): Promise<YTNamespace> {
  const w = window as unknown as { YT?: YTNamespace & { Player?: unknown }; onYouTubeIframeAPIReady?: () => void };
  if (w.YT?.Player) return Promise.resolve(w.YT);
  if (ytReady) return ytReady;
  ytReady = new Promise((resolve, reject) => {
    const prev = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve(w.YT!);
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    s.onerror = () => {
      ytReady = null; // 次に開いたとき読み直す
      s.remove();
      reject(new Error("YouTube の再生画面を読み込めませんでした"));
    };
    document.head.appendChild(s);
  });
  return ytReady;
}
