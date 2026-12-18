"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Loader2, Maximize, Minimize, Music, Pause, Play, Repeat, ScanFace, Settings, Shuffle,
  SkipBack, SkipForward, Volume2, VolumeX, X,
} from "lucide-react";
import { formatDate } from "@/lib/utils";
import { mediaStopAt, SlideshowQueue, type SlideshowOrder } from "@/lib/gallery/slideshow";
import type { GalleryItem } from "./gallery-types";
import {
  loadedMedia, mediaFor, preloadImage, releaseAllMedia, releaseMediaExcept, unlockSlideshowMedia, waitMediaReady,
} from "./slideshow-media";

interface Settings {
  order: SlideshowOrder;
  /** 画像を見せる秒数 */
  intervalSec: number;
  /** 音声も流す */
  includeAudio: boolean;
  /** 坂井新奈の顔が大きく写っているものだけ (顔認識の枠の大きさで絞る。切り抜きはそのまま) */
  largeOnly: boolean;
  /** 動画・音声をここで打ち切って次へ (秒)。0 なら最後まで */
  maxMediaSec: number;
}

const DEFAULT_SETTINGS: Settings = {
  order: "sequential",
  intervalSec: 8,
  includeAudio: false,
  largeOnly: true,
  maxMediaSec: 300,
};
const INTERVALS = [4, 6, 8, 12, 20, 30];
const MEDIA_CAPS = [
  { sec: 60, label: "1分" },
  { sec: 180, label: "3分" },
  { sec: 300, label: "5分" },
  { sec: 600, label: "10分" },
  { sec: 0, label: "最後まで" },
];
const STORAGE_KEY = "akashic.gallery.slideshow";
/** 重ねて切り替える長さ */
const FADE_MS = 800;
/** 次のものが読み込めるまで待つ長さ。来なければ飛ばす */
const READY_TIMEOUT_MS = 12_000;
/** 操作のボタンを隠すまで */
const UI_HIDE_MS = 3_000;
/** 戻れる数 */
const HISTORY_MAX = 50;
/** 続けて読み込めなかったら一度休む数 */
const MAX_SKIPS = 8;

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const s = JSON.parse(raw) as Partial<Settings>;
    return {
      order: s.order === "random" ? "random" : "sequential",
      intervalSec: INTERVALS.includes(s.intervalSec ?? -1) ? s.intervalSec! : DEFAULT_SETTINGS.intervalSec,
      includeAudio: s.includeAudio === true,
      largeOnly: s.largeOnly !== false,
      maxMediaSec: MEDIA_CAPS.some((c) => c.sec === s.maxMediaSec) ? s.maxMediaSec! : DEFAULT_SETTINGS.maxMediaSec,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** 画面に出している 1 枚。同じものが続いても別の層として重ねられるように通し番号を持つ */
interface Shown {
  item: GalleryItem;
  n: number;
}

function isDesktop(): boolean {
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/** 大きい画像が読めなかった (まだ作っていない) アセット。ページを開き直すまで覚えておき、サムネイルで出す */
const largeMissing = new Set<string>();

/**
 * 画像に出す URL。PC は大きい画像 (1920px、非公開 R2) を使い、スマホは今のサムネイル (640px、公開 R2) のまま。
 * どちらも R2 から直接読むので Vercel の転送量にはならない
 */
function imageUrl(item: GalleryItem): string | null {
  if (item.largeUrl && !largeMissing.has(item.assetId) && isDesktop()) return item.largeUrl;
  return item.thumbnailUrl;
}

type FsDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => void };

function fullscreenElement(): Element | null {
  const d = document as FsDocument;
  return d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
}

function canFullscreen(): boolean {
  const d = document as Document & { webkitFullscreenEnabled?: boolean };
  return !!(d.fullscreenEnabled || d.webkitFullscreenEnabled);
}

/**
 * ギャラリーのスライドショー。今の絞り込みの結果を、順番かランダムで途切れなく流し続ける。
 *
 * - 画像は決めた秒数で次へ。動画・音声は最後まで (長いものは上限で打ち切って) 再生してから次へ
 * - 次のものは読み込み終わるまで今のものを出したままにし、読めたら重ねて切り替える (黒い画面を挟まない)
 * - 先読みは画像 2 枚・動画か音声 1 本まで。要素は使い回し、使い終わったら手放す (slideshow-media.ts)
 * - メディアは今と同じく R2 から直接読む (画像は公開 R2 のサムネイル、動画・音声は非公開 R2 の署名付き URL)。
 *   Drive の中継 (Vercel の関数) は使わないので、流しっぱなしにしても Vercel の転送量は増えない
 * - PC: 開くとフルスクリーン。Space で一時停止、←→ で前後、Esc で終わる。F でフルスクリーンの切り替え
 * - スマホ: タップで操作を出す / 隠す、左右のスワイプで前後、下へ引くと閉じる。ページは拡大しない
 * - 流している間は画面を消さない (Wake Lock)
 */
export function GallerySlideshow({
  filterQuery,
  faceEntityId,
  onClose,
}: {
  /** 一覧と同じ絞り込み (/api/gallery のクエリ文字列) */
  filterQuery: string;
  /** 「大きく写っているものだけ」で顔の大きさを見る人 (一覧の顔認識を切っていても、この人の顔で絞る) */
  faceEntityId: string | null;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [cur, setCur] = useState<Shown | null>(null);
  const [prev, setPrev] = useState<Shown | null>(null);
  /** 音声を流している間に後ろへぼかして出す、最後に見せた画像・動画 */
  const [backdrop, setBackdrop] = useState<GalleryItem | null>(null);
  const [status, setStatus] = useState<"loading" | "playing" | "empty" | "retry">("loading");
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  /** 自動再生を断られた (消音でも)。タップしてもらう */
  const [needsTap, setNeedsTap] = useState(false);
  const [uiVisible, setUiVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsSupported, setFsSupported] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const curRef = useRef<Shown | null>(null);
  curRef.current = cur;
  const prevRef = useRef<Shown | null>(null);
  prevRef.current = prev;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const counter = useRef(0);
  const history = useRef<{ items: GalleryItem[]; pos: number }>({ items: [], pos: -1 });
  /** 送りの通し番号。新しい送りが始まったら古い送りは結果を捨てる */
  const advSeq = useRef(0);
  /** 自動で次へ送るのは 1 枚につき 1 回 (動画の timeupdate が何度来ても) */
  const autoFor = useRef<number | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closed = useRef(false);
  const takeLock = useRef<Promise<void>>(Promise.resolve());

  const makeQueue = useCallback(
    (s: Settings) =>
      new SlideshowQueue(
        {
          ids: async () => {
            const q = new URLSearchParams(filterQuery);
            if (s.largeOnly && faceEntityId && q.get("clips") !== "1") {
              q.set("face", faceEntityId);
              q.set("large", "1");
            }
            if (s.includeAudio) q.set("audio", "1");
            const res = await fetch(`/api/gallery/slideshow?${q}`);
            if (!res.ok) throw new Error(`ids ${res.status}`);
            return ((await res.json()) as { ids: string[] }).ids;
          },
          items: async (ids) => {
            const clips = new URLSearchParams(filterQuery).get("clips") === "1" ? "&clips=1" : "";
            const res = await fetch(`/api/gallery/slideshow?ids=${ids.map(encodeURIComponent).join(",")}${clips}`);
            if (!res.ok) throw new Error(`items ${res.status}`);
            return ((await res.json()) as { items: GalleryItem[] }).items;
          },
        },
        s.order
      ),
    [filterQuery, faceEntityId]
  );
  const queueRef = useRef<SlideshowQueue | null>(null);
  if (!queueRef.current) queueRef.current = makeQueue(settings);

  /** 今・消えていく前・これから出すものの要素は手放さない */
  const keepIds = useCallback((...extra: GalleryItem[]) => {
    const s = new Set<string>(extra.map((it) => it.id));
    if (curRef.current) s.add(curRef.current.item.id);
    if (prevRef.current) s.add(prevRef.current.item.id);
    return s;
  }, []);

  /** 出せる状態になるまで読む (画像は描ける状態まで、動画・音声は最初の 1 コマまで) */
  const prepare = useCallback(
    async (item: GalleryItem): Promise<boolean> => {
      if (item.kind === "image") {
        const url = imageUrl(item);
        if (url && url !== item.thumbnailUrl) {
          if (await preloadImage(url, READY_TIMEOUT_MS)) return true;
          largeMissing.add(item.assetId);
        }
        return item.thumbnailUrl ? preloadImage(item.thumbnailUrl, READY_TIMEOUT_MS) : false;
      }
      const el = mediaFor(item, keepIds(item));
      return el ? waitMediaReady(el, READY_TIMEOUT_MS) : false;
    },
    [keepIds]
  );

  /** 次の 2〜3 件を先に読んでおく。画像は 2 枚、動画・音声はすぐ次の 1 本だけ */
  const preloadUpcoming = useCallback(async () => {
    const q = queueRef.current!;
    try {
      await q.ensure(3);
    } catch {
      return;
    }
    if (q !== queueRef.current || closed.current) return;
    const h = history.current;
    // 履歴を戻っている間は、次に出すのは履歴のもの
    const next = h.pos < h.items.length - 1 ? [h.items[h.pos + 1]] : q.peek(2);
    for (const it of next) {
      const url = it.kind === "image" ? imageUrl(it) : null;
      if (url) {
        void preloadImage(url, 30_000).then((ok) => {
          // 大きい画像がまだ無い: 出すときにもう一度 404 を待たない
          if (!ok && url !== it.thumbnailUrl) largeMissing.add(it.assetId);
        });
      }
    }
    const first = next[0];
    if (first && first.kind !== "image") mediaFor(first, keepIds(first));
  }, [keepIds]);

  const commit = useCallback(
    (item: GalleryItem, historyPos: number | null) => {
      const h = history.current;
      if (historyPos !== null) {
        h.pos = historyPos;
      } else {
        h.items = h.items.slice(0, h.pos + 1);
        h.items.push(item);
        if (h.items.length > HISTORY_MAX) h.items.shift();
        h.pos = h.items.length - 1;
      }
      const old = curRef.current;
      if (old) loadedMedia(old.item.id)?.pause();
      const el = item.kind === "image" ? null : loadedMedia(item.id);
      if (el) {
        if (el.currentTime > 0) el.currentTime = 0;
        el.muted = mutedRef.current;
      }
      const shown = { item, n: ++counter.current };
      curRef.current = shown;
      prevRef.current = old;
      setPrev(old);
      setCur(shown);
      setStatus("playing");
      setNeedsTap(false);
      if (item.kind !== "audio") setBackdrop(item);
      if (fadeTimer.current) clearTimeout(fadeTimer.current);
      fadeTimer.current = setTimeout(() => {
        prevRef.current = null;
        setPrev(null);
        // 消えていった前のものの要素を手放す (次に出すものの先読みは残す)
        const h2 = history.current;
        const upcoming = h2.pos < h2.items.length - 1 ? [h2.items[h2.pos + 1]] : queueRef.current!.peek(1);
        releaseMediaExcept(keepIds(...upcoming));
      }, FADE_MS);
      void preloadUpcoming();
    },
    [keepIds, preloadUpcoming]
  );

  const advance = useCallback(
    async (dir: 1 | -1) => {
      const seq = ++advSeq.current;
      if (retryTimer.current) clearTimeout(retryTimer.current);
      const h = history.current;
      if (dir === -1) {
        if (h.pos <= 0) return;
        const target = h.items[h.pos - 1];
        await prepare(target);
        if (seq !== advSeq.current || closed.current) return;
        commit(target, h.pos - 1);
        return;
      }
      if (h.pos < h.items.length - 1) {
        const target = h.items[h.pos + 1];
        await prepare(target);
        if (seq !== advSeq.current || closed.current) return;
        commit(target, h.pos + 1);
        return;
      }
      for (let skips = 0; skips < MAX_SKIPS; skips++) {
        const q = queueRef.current!;
        // 取り消された送りが取り出したものは、次の送りで出す (連打・開き直しで 1 件飛ばさない)
        const putBack = (it: GalleryItem) => {
          if (q === queueRef.current) q.pushFront(it);
        };
        // 取り出しは 1 つずつ。取り消されていたらその場で戻してから次の送りに渡す
        // (同時に取り出すと、取り消された方が先頭を持っていき、戻すまでに次のものが出てしまう)
        const before = takeLock.current;
        let release!: () => void;
        takeLock.current = new Promise<void>((r) => (release = r));
        let target: GalleryItem | null;
        try {
          await before;
          target = await q.next();
          if (seq !== advSeq.current || closed.current) {
            if (target) putBack(target);
            return;
          }
        } catch {
          if (seq !== advSeq.current || closed.current) return;
          // 通信が切れた: 今のものを出したまま、少し待ってやり直す
          setStatus((s) => (s === "loading" ? "loading" : "retry"));
          retryTimer.current = setTimeout(() => void advance(1), 5_000);
          return;
        } finally {
          release();
        }
        if (!target) {
          if (!curRef.current) setStatus("empty");
          return;
        }
        const ok = await prepare(target);
        if (seq !== advSeq.current || closed.current) {
          if (ok) putBack(target);
          return;
        }
        if (ok) {
          commit(target, null);
          return;
        }
      }
      // 続けて読めなかった: 少し休んでから続ける
      retryTimer.current = setTimeout(() => void advance(1), 5_000);
    },
    [commit, prepare]
  );

  /** 画像の時間が来た・動画が終わったときの送り。1 枚につき 1 回だけ */
  const autoNext = useCallback(
    (n: number) => {
      if (autoFor.current === n) return;
      autoFor.current = n;
      void advance(1);
    },
    [advance]
  );

  // 始める
  useEffect(() => {
    closed.current = false;
    void advance(1);
    return () => {
      closed.current = true;
      advSeq.current++;
      if (retryTimer.current) clearTimeout(retryTimer.current);
      if (fadeTimer.current) clearTimeout(fadeTimer.current);
      releaseAllMedia();
    };
  }, [advance]);

  // 設定を覚えておく
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // 保存できなくても流せる
    }
  }, [settings]);

  // 順番・ランダム、音声の有無、大きさの絞り込みを変えたら、次から新しい並びで流す (今のものはそのまま)
  const queueKey = `${settings.order}:${settings.includeAudio}:${settings.largeOnly}`;
  const lastQueueKey = useRef(queueKey);
  useEffect(() => {
    if (lastQueueKey.current === queueKey) return;
    lastQueueKey.current = queueKey;
    queueRef.current = makeQueue(settingsRef.current);
    const h = history.current;
    h.items = h.items.slice(0, h.pos + 1);
    if (curRef.current) {
      void preloadUpcoming();
    } else {
      setStatus("loading");
      void advance(1);
    }
  }, [queueKey, makeQueue, preloadUpcoming, advance]);

  // ---- 画像: 決めた秒数で次へ (一時停止したら残りを覚えておく) ----
  const imageClock = useRef<{ n: number; elapsed: number }>({ n: -1, elapsed: 0 });
  const curN = cur?.n ?? -1;
  const curKind = cur?.item.kind;
  useEffect(() => {
    if (curN < 0 || curKind !== "image" || paused || needsTap) return;
    const clock = imageClock.current;
    if (clock.n !== curN) {
      clock.n = curN;
      clock.elapsed = 0;
    }
    const startedAt = Date.now();
    const timer = setTimeout(() => autoNext(curN), Math.max(0, settings.intervalSec * 1000 - clock.elapsed));
    return () => {
      clearTimeout(timer);
      if (clock.n === curN) clock.elapsed += Date.now() - startedAt;
    };
  }, [curN, curKind, paused, needsTap, settings.intervalSec, autoNext]);

  // ---- 動画・音声: 最後まで (上限まで) 再生して次へ ----
  const play = useCallback((el: HTMLMediaElement) => {
    el.play().then(
      () => setNeedsTap(false),
      (err: DOMException) => {
        if (err?.name !== "NotAllowedError") return; // src の差し替えで止まった (AbortError) などは気にしない
        // 音付きの自動再生を断られた: 動画は消音にして流し続け、ボタンで音を戻してもらう。音声は止めてタップを待つ
        if (!el.muted && el instanceof HTMLVideoElement) {
          el.muted = true;
          setMuted(true);
          el.play().catch(() => setNeedsTap(true));
        } else {
          setNeedsTap(true);
        }
      }
    );
  }, []);

  useEffect(() => {
    if (!cur || cur.item.kind === "image") return;
    const n = cur.n;
    const el = loadedMedia(cur.item.id) ?? mediaFor(cur.item, keepIds());
    if (!el) {
      autoNext(n);
      return;
    }
    const onEnded = () => autoNext(n);
    const onError = () => autoNext(n);
    const onTime = () => {
      const stopAt = mediaStopAt(settingsRef.current.maxMediaSec);
      if (stopAt !== null && el.currentTime >= stopAt) {
        el.pause();
        autoNext(n);
      }
    };
    el.addEventListener("ended", onEnded);
    el.addEventListener("error", onError);
    el.addEventListener("timeupdate", onTime);
    if (paused) el.pause();
    else if (autoFor.current !== n) play(el);
    return () => {
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("error", onError);
      el.removeEventListener("timeupdate", onTime);
    };
  }, [cur, paused, play, autoNext, keepIds]);

  useEffect(() => {
    if (!cur || cur.item.kind === "image") return;
    const el = loadedMedia(cur.item.id);
    if (el) el.muted = muted;
  }, [muted, cur]);

  // ---- 操作 ----
  const togglePause = useCallback(() => {
    unlockSlideshowMedia();
    setPaused((p) => !p);
  }, []);

  const tapToPlay = useCallback(() => {
    unlockSlideshowMedia();
    const c = curRef.current;
    setPaused(false);
    setNeedsTap(false);
    if (c && c.item.kind !== "image") {
      const el = loadedMedia(c.item.id);
      if (el) play(el);
    }
  }, [play]);

  const toggleMute = useCallback(() => {
    unlockSlideshowMedia();
    setMuted((m) => {
      const next = !m;
      const c = curRef.current;
      const el = c && c.item.kind !== "image" ? loadedMedia(c.item.id) : null;
      if (el) {
        // 利用者の操作の中で切り替える (iOS は操作の外で音を出させない)
        el.muted = next;
        if (!next && el.paused && !paused) play(el);
      }
      return next;
    });
  }, [paused, play]);

  // ---- フルスクリーン ----
  /** 自分から入ったフルスクリーン。利用者が Esc などで抜けたら、スライドショーも終える */
  const fsWanted = useRef(false);
  const enterFullscreen = useCallback(() => {
    const el = rootRef.current as FsElement | null;
    if (!el || fullscreenElement()) return;
    fsWanted.current = true;
    try {
      if (el.requestFullscreen) el.requestFullscreen({ navigationUI: "hide" }).catch(() => (fsWanted.current = false));
      else el.webkitRequestFullscreen?.();
    } catch {
      fsWanted.current = false;
    }
  }, []);
  const exitFullscreen = useCallback(() => {
    fsWanted.current = false;
    const d = document as FsDocument;
    if (!fullscreenElement()) return;
    if (d.exitFullscreen) d.exitFullscreen().catch(() => {});
    else d.webkitExitFullscreen?.();
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (fullscreenElement()) exitFullscreen();
    else enterFullscreen();
  }, [enterFullscreen, exitFullscreen]);

  const close = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    exitFullscreen();
    releaseAllMedia();
    onClose();
  }, [exitFullscreen, onClose]);

  useEffect(() => {
    setFsSupported(canFullscreen());
    // PC は開いたらそのままフルスクリーンにする (開くボタンを押した直後なので許される)
    if (isDesktop()) enterFullscreen();
    const onChange = () => {
      const fs = !!fullscreenElement();
      setIsFullscreen(fs);
      if (!fs && fsWanted.current) {
        // Esc (ブラウザがフルスクリーンを抜けるのに使い、ページには届かない) で抜けた
        fsWanted.current = false;
        close();
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, [enterFullscreen, close]);

  // ---- 操作のボタンを数秒で隠す ----
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepUiOpen = paused || settingsOpen || needsTap || status !== "playing";
  const poke = useCallback(() => {
    setUiVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setUiVisible(false), UI_HIDE_MS);
  }, []);
  useEffect(() => {
    if (keepUiOpen) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      setUiVisible(true);
    } else {
      poke();
    }
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [keepUiOpen, poke]);

  // ---- キーボード (PC) ----
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (settingsOpen) setSettingsOpen(false);
        else close();
        return;
      }
      if (e.key === " " || e.key === "k") {
        // ボタンの上の Space はボタンに任せる
        if (t?.closest("button")) return;
        e.preventDefault();
        togglePause();
      } else if (e.key === "ArrowRight") {
        void advance(1);
      } else if (e.key === "ArrowLeft") {
        void advance(-1);
      } else if (e.key === "f" || e.key === "F") {
        toggleFullscreen();
      } else if (e.key === "m" || e.key === "M") {
        toggleMute();
      } else {
        return;
      }
      if (!keepUiOpen) poke();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [advance, close, togglePause, toggleFullscreen, toggleMute, settingsOpen, keepUiOpen, poke]);

  // ---- 画面を消さない (流している間だけ) ----
  useEffect(() => {
    if (paused || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const request = async () => {
      if (document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        const l = await navigator.wakeLock.request("screen");
        if (cancelled) void l.release();
        else lock = l;
      } catch {
        // 省電力モードなどで断られたら諦める
      }
    };
    void request();
    // 別のタブ・アプリへ移ると外れるので、戻ったら取り直す
    const onVisible = () => void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => {});
    };
  }, [paused]);

  // ---- ロック画面・キーボードのメディアキー ----
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a: MediaSessionAction, h: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(a, h);
      } catch {
        // 対応していない操作
      }
    };
    set("play", () => setPaused(false));
    set("pause", () => setPaused(true));
    set("nexttrack", () => void advance(1));
    set("previoustrack", () => void advance(-1));
    return () => {
      for (const a of ["play", "pause", "nexttrack", "previoustrack"] as const) set(a, null);
      ms.metadata = null;
    };
  }, [advance]);
  useEffect(() => {
    if (!cur || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    const art = cur.item.thumbnailUrl ?? backdrop?.thumbnailUrl;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: cur.item.title || "(無題)",
      album: "ギャラリー",
      artwork: art ? [{ src: art }] : [],
    });
  }, [cur, backdrop]);

  // ---- 裏のページを動かさない・拡大させない ----
  useEffect(() => {
    const html = document.documentElement;
    const prevOverflow = html.style.overflow;
    html.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    // iOS Safari のピンチ拡大
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("gesturestart", stop);
    return () => {
      html.style.overflow = prevOverflow;
      document.body.style.overflow = "";
      document.removeEventListener("gesturestart", stop);
    };
  }, []);

  // ---- 指・マウス ----
  const pointer = useRef<{ id: number; x: number; y: number; t: number } | null>(null);
  const lastClick = useRef(0);
  function onPointerDown(e: React.PointerEvent) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    unlockSlideshowMedia();
    pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp };
  }
  function onPointerUp(e: React.PointerEvent) {
    const p = pointer.current;
    pointer.current = null;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      void advance(dx < 0 ? 1 : -1);
      return;
    }
    if (dy > 120 && dy > Math.abs(dx) * 1.5 && e.pointerType !== "mouse") {
      close();
      return;
    }
    if (Math.hypot(dx, dy) > 10) return;
    if (settingsOpen) {
      setSettingsOpen(false);
      return;
    }
    // マウスのダブルクリックはフルスクリーンの切り替え (動画のプレイヤーと同じ)
    if (e.pointerType === "mouse" && e.timeStamp - lastClick.current < 300) {
      lastClick.current = 0;
      toggleFullscreen();
      return;
    }
    lastClick.current = e.timeStamp;
    if (keepUiOpen) return;
    if (uiVisible) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      setUiVisible(false);
    } else {
      poke();
    }
  }
  function onMouseMove(e: React.PointerEvent) {
    if (e.pointerType === "mouse" && !keepUiOpen) poke();
  }

  const update = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }));
  const showUi = uiVisible || keepUiOpen;
  const item = cur?.item ?? null;
  const h = history.current;

  return (
    <div
      ref={rootRef}
      className={`fixed inset-0 z-[60] bg-black text-white select-none overscroll-none touch-none ${showUi ? "" : "cursor-none"}`}
      role="dialog"
      aria-modal="true"
      aria-label="スライドショー"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerMove={onMouseMove}
      onPointerCancel={() => (pointer.current = null)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <style>{SLIDESHOW_CSS}</style>

      {/* 出しているもの。次のものは前のものの上に重ねて現れる */}
      <div className="absolute inset-0 overflow-hidden">
        {prev && <Layer key={prev.n} shown={prev} backdrop={backdrop} paused intervalSec={settings.intervalSec} />}
        {cur && (
          <Layer
            key={cur.n}
            shown={cur}
            backdrop={backdrop}
            paused={paused || needsTap}
            intervalSec={settings.intervalSec}
            fadeIn={cur.n > 1}
          />
        )}
      </div>

      {status === "loading" && !cur && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <Loader2 size={36} className="animate-spin text-white/70" />
        </div>
      )}
      {status === "empty" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center">
          <p className="text-base">流せるものがありません</p>
          <p className="text-xs text-white/60">動画・音声は、再生用のコピーがあるものだけを流します</p>
        </div>
      )}
      {needsTap && (
        <div className="absolute inset-0 flex items-center justify-center">
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={tapToPlay}
            className="flex items-center gap-2 rounded-full bg-white/90 px-6 py-3 text-base font-medium text-slate-900 active:bg-white"
          >
            <Play size={20} className="fill-current" />
            タップして再生
          </button>
        </div>
      )}

      {/* 上の帯 */}
      <div
        inert={!showUi}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        className={`absolute top-0 inset-x-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/60 to-transparent pl-[max(1rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))] pb-10 transition-opacity duration-300 ${
          showUi ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <span className="text-xs text-white/70">
          スライドショー・{settings.order === "random" ? "ランダム" : "順番"}
          {status === "retry" && <span className="ml-2 text-amber-300">読み込みに失敗しました。やり直しています…</span>}
        </span>
        <div className="flex items-center">
          {fsSupported && (
            <IconButton onClick={toggleFullscreen} label={isFullscreen ? "フルスクリーンをやめる (F)" : "フルスクリーン (F)"}>
              {isFullscreen ? <Minimize size={22} /> : <Maximize size={22} />}
            </IconButton>
          )}
          <IconButton onClick={close} label="終わる (Esc)">
            <X size={26} />
          </IconButton>
        </div>
      </div>

      {/* 下の帯 */}
      <div
        inert={!showUi}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        className={`absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/50 to-transparent pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-16 pb-[max(1rem,env(safe-area-inset-bottom))] transition-opacity duration-300 ${
          showUi ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="mx-auto max-w-3xl">
          {settingsOpen && <SettingsPanel settings={settings} onChange={update} />}
          {item && (
            <>
              <p className="text-sm font-medium line-clamp-1">{item.title || "(無題)"}</p>
              <p className="text-xs text-white/60 mt-0.5">
                {formatDate(item.canonicalDate ?? item.createdAt)}
                {item.kind === "audio" && "・音声"}
                {item.clip && "・切り抜き"}
              </p>
            </>
          )}
          <div className="mt-2 h-1 rounded-full bg-white/20 overflow-hidden">
            {cur && cur.item.kind === "image" ? (
              <div
                key={`${cur.n}-${settings.intervalSec}`}
                className="h-full bg-white/80 origin-left"
                style={{
                  animation: `ss-progress ${settings.intervalSec}s linear forwards`,
                  animationPlayState: paused || needsTap ? "paused" : "running",
                }}
              />
            ) : cur ? (
              <MediaProgress key={cur.n} itemId={cur.item.id} maxSec={settings.maxMediaSec} />
            ) : null}
          </div>
          <div className="mt-3 flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={() => update({ order: settings.order === "random" ? "sequential" : "random" })}
              aria-label={settings.order === "random" ? "ランダム (押すと順番)" : "順番 (押すとランダム)"}
              title={settings.order === "random" ? "ランダム (押すと順番)" : "順番 (押すとランダム)"}
              className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-sm text-white/90 active:bg-white/20 [@media(hover:hover)]:hover:bg-white/10"
            >
              {settings.order === "random" ? <Shuffle size={20} /> : <Repeat size={20} />}
              <span className="hidden sm:inline">{settings.order === "random" ? "ランダム" : "順番"}</span>
            </button>
            <div className="flex items-center gap-1 sm:gap-3">
              <IconButton onClick={() => void advance(-1)} label="前へ (←)" disabled={h.pos <= 0}>
                <SkipBack size={24} className="fill-current" />
              </IconButton>
              <button
                type="button"
                onClick={togglePause}
                aria-label={paused ? "再生 (Space)" : "一時停止 (Space)"}
                title={paused ? "再生 (Space)" : "一時停止 (Space)"}
                className="flex h-14 w-14 items-center justify-center rounded-full bg-white text-slate-900 active:bg-white/80"
              >
                {paused ? <Play size={26} className="ml-0.5 fill-current" /> : <Pause size={26} className="fill-current" />}
              </button>
              <IconButton onClick={() => void advance(1)} label="次へ (→)">
                <SkipForward size={24} className="fill-current" />
              </IconButton>
            </div>
            <div className="flex items-center">
              <IconButton onClick={toggleMute} label={muted ? "音を出す (M)" : "消音 (M)"}>
                {muted ? <VolumeX size={22} /> : <Volume2 size={22} />}
              </IconButton>
              <IconButton onClick={() => setSettingsOpen((o) => !o)} label="設定" pressed={settingsOpen}>
                <Settings size={22} />
              </IconButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const SLIDESHOW_CSS = `
@keyframes ss-fade-in { from { opacity: 0 } to { opacity: 1 } }
@keyframes ss-progress { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@keyframes ss-drift { from { transform: scale(1) } to { transform: scale(1.06) } }
@keyframes ss-pulse { 0%, 100% { transform: scale(1); opacity: .9 } 50% { transform: scale(1.06); opacity: 1 } }
@media (prefers-reduced-motion: reduce) {
  .ss-drift, .ss-pulse { animation: none !important }
}
`;

function IconButton({
  onClick,
  label,
  children,
  disabled,
  pressed,
}: {
  onClick: () => void;
  label: string;
  children: React.ReactNode;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-pressed={pressed}
      className={`flex h-11 w-11 items-center justify-center rounded-full text-white/90 active:bg-white/20 [@media(hover:hover)]:hover:bg-white/10 disabled:opacity-30 ${
        pressed ? "bg-white/20" : ""
      }`}
    >
      {children}
    </button>
  );
}

/**
 * 1 枚分の層。画像・動画は、余白に同じ絵をぼかして敷く (縦長の写真を横長の画面に出しても黒い帯にならない)。
 * 音声は最後に見せた画像・動画をぼかして敷き、真ん中にタイトルを出す
 */
function Layer({
  shown,
  backdrop,
  paused,
  intervalSec,
  fadeIn,
}: {
  shown: Shown;
  backdrop: GalleryItem | null;
  paused: boolean;
  intervalSec: number;
  fadeIn?: boolean;
}) {
  const { item } = shown;
  const bg = item.kind === "audio" ? backdrop?.thumbnailUrl : item.thumbnailUrl;
  return (
    <div
      className="absolute inset-0 bg-black"
      style={fadeIn ? { animation: `ss-fade-in ${FADE_MS}ms ease-out both` } : undefined}
    >
      {bg && (
        <img
          src={bg}
          alt=""
          aria-hidden
          draggable={false}
          className={`absolute inset-0 h-full w-full object-cover scale-110 blur-2xl ${item.kind === "audio" ? "opacity-50" : "opacity-35"}`}
        />
      )}
      {item.kind === "image" && item.thumbnailUrl && (
        <img
          src={imageUrl(item) ?? item.thumbnailUrl}
          // 先読みの後に大きい画像が読めなくなった (署名の期限など) ときはサムネイルに戻す
          onError={(e) => {
            if (e.currentTarget.src !== item.thumbnailUrl && item.thumbnailUrl) {
              largeMissing.add(item.assetId);
              e.currentTarget.src = item.thumbnailUrl;
            }
          }}
          alt={item.title}
          draggable={false}
          className="ss-drift absolute inset-0 h-full w-full object-contain [-webkit-touch-callout:none]"
          // ゆっくり寄る (止めている間は止める)
          style={{
            animation: `ss-drift ${intervalSec + FADE_MS / 1000}s linear forwards`,
            animationPlayState: paused ? "paused" : "running",
          }}
        />
      )}
      {item.kind === "video" && <VideoMount itemId={item.id} />}
      {item.kind === "audio" && <AudioCard item={item} paused={paused} />}
    </div>
  );
}

/** 使い回しの <video> をこの層に差し込む */
function VideoMount({ itemId }: { itemId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = loadedMedia(itemId);
    if (el && ref.current && el.parentElement !== ref.current) ref.current.appendChild(el);
  }, [itemId]);
  return <div ref={ref} className="absolute inset-0 flex items-center justify-center" />;
}

/** 音声を流している間の真ん中 */
function AudioCard({ item, paused }: { item: GalleryItem; paused: boolean }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-6 px-8 text-center">
      <div
        className="ss-pulse flex h-36 w-36 items-center justify-center rounded-full bg-white/10 ring-1 ring-white/20 backdrop-blur-md sm:h-44 sm:w-44"
        style={{ animation: "ss-pulse 2.4s ease-in-out infinite", animationPlayState: paused ? "paused" : "running" }}
      >
        <Music size={64} className="text-white/90" />
      </div>
      <div className="max-w-xl">
        <p className="text-lg font-medium leading-snug line-clamp-3 sm:text-2xl">{item.title || "(無題)"}</p>
        <p className="mt-2 text-sm text-white/70">{formatDate(item.canonicalDate ?? item.createdAt)}</p>
      </div>
    </div>
  );
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 動画・音声の進み具合 (進みで描き直すのはこの部品だけ) */
function MediaProgress({ itemId, maxSec }: { itemId: string; maxSec: number }) {
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  useEffect(() => {
    const el = loadedMedia(itemId);
    if (!el) return;
    const sync = () => {
      setT(el.currentTime);
      setDur(Number.isFinite(el.duration) ? el.duration : 0);
    };
    sync();
    const events = ["timeupdate", "durationchange", "loadedmetadata", "seeked"];
    for (const ev of events) el.addEventListener(ev, sync);
    return () => {
      for (const ev of events) el.removeEventListener(ev, sync);
    };
  }, [itemId]);
  const end = maxSec > 0 && dur > 0 ? Math.min(dur, maxSec) : dur;
  return (
    <div className="relative h-full">
      <div className="h-full bg-white/80" style={{ width: end > 0 ? `${Math.min(100, (t / end) * 100)}%` : "0%" }} />
      <span className="sr-only">
        {formatTime(t)} / {formatTime(end)}
      </span>
    </div>
  );
}

function SettingsPanel({ settings, onChange }: { settings: Settings; onChange: (p: Partial<Settings>) => void }) {
  const chip = (active: boolean) =>
    `shrink-0 rounded-full px-3 py-1.5 text-sm transition-colors ${
      active ? "bg-white text-slate-900" : "bg-white/15 text-white active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25"
    }`;
  return (
    <div className="mb-4 space-y-3 rounded-2xl bg-black/60 p-4 ring-1 ring-white/15 backdrop-blur-md">
      <div>
        <p className="mb-1.5 text-xs text-white/60">画像を見せる秒数</p>
        <div className="flex flex-wrap gap-1.5">
          {INTERVALS.map((s) => (
            <button key={s} type="button" className={chip(settings.intervalSec === s)} onClick={() => onChange({ intervalSec: s })}>
              {s}秒
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-xs text-white/60">動画・音声が長いときに次へ送るまで</p>
        <div className="flex flex-wrap gap-1.5">
          {MEDIA_CAPS.map((c) => (
            <button key={c.sec} type="button" className={chip(settings.maxMediaSec === c.sec)} onClick={() => onChange({ maxMediaSec: c.sec })}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <SwitchRow
        checked={settings.largeOnly}
        onToggle={() => onChange({ largeOnly: !settings.largeOnly })}
        icon={<ScanFace size={16} />}
        label="大きく写っているものだけ"
        note="顔が画像の高さの 1 割以上のもの (切り抜きはそのまま)"
      />
      <SwitchRow
        checked={settings.includeAudio}
        onToggle={() => onChange({ includeAudio: !settings.includeAudio })}
        icon={<Music size={16} />}
        label="音声も流す"
        note="音声だけのデータも混ぜます (再生用のコピーがあるものだけ)"
      />
    </div>
  );
}

function SwitchRow({
  checked,
  onToggle,
  icon,
  label,
  note,
}: {
  checked: boolean;
  onToggle: () => void;
  icon: ReactNode;
  label: string;
  note: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={onToggle} className="flex w-full items-center justify-between gap-3 text-left">
      <span>
        <span className="flex items-center gap-1.5 text-sm">
          {icon}
          {label}
        </span>
        <span className="mt-0.5 block text-xs text-white/60">{note}</span>
      </span>
      <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? "bg-emerald-500" : "bg-white/25"}`}>
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`}
        />
      </span>
    </button>
  );
}
