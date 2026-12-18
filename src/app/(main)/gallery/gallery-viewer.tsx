"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, ExternalLink, EyeOff, Film, Loader2, Pause, Play, Volume2, VolumeX, X, ZoomIn } from "lucide-react";
import { AddToDossier, QuickAddToLastDossier } from "@/components/add-to-dossier";
import { formatDate } from "@/lib/utils";
import type { GalleryItem, NotNinaScope } from "./gallery-types";

interface EditableDossier { id: string; title: string }

/** 隣の写真との隙間 (iOS の写真アプリのように、送るときに黒い帯が見える) */
const SLIDE_GAP = 24;
const MAX_SCALE = 6;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_MS = 280;
/** 送る・閉じるのに要る指の移動 (画面の幅・高さに対する割合ではなく px / 速度) */
const SWIPE_DISTANCE_RATIO = 0.22;
const SWIPE_VELOCITY = 0.45; // px/ms
const DISMISS_DISTANCE = 110;
const ANIM_MS = 260;

/** R2 のサムネイル (640px の webp)。Vercel の関数を通らないので先読みしても転送量が増えない */
function isR2Thumb(item: GalleryItem): boolean {
  return !!item.thumbnailUrl?.includes("/thumbnails/");
}

/**
 * 1 枚目に出す画像。R2 のサムネイルがあればそれ、無ければ Drive の原寸 (プロキシ経由) にする。
 * 動画の storageKey は mp4 本体なので <img> に出せない。動画は R2 サムネイルだけを使う
 */
function baseUrl(item: GalleryItem): string {
  if (isR2Thumb(item)) return item.thumbnailUrl!;
  if (item.kind === "image" && item.storageProvider === "gdrive" && item.storageKey) {
    return `/api/drive-image/${item.storageKey}`;
  }
  return item.thumbnailUrl ?? "";
}

/**
 * 拡大したときに差し替える原寸。Drive の原寸は Vercel の関数が中継する (Fast Origin Transfer に課金される。
 * docs/performance.md) ので、見ているだけの写真や隣の写真では取らず、拡大したときと「原寸」を押したときだけ取る
 */
function fullUrl(item: GalleryItem): string | null {
  if (item.kind !== "image" || !isR2Thumb(item)) return null;
  if (item.storageProvider === "gdrive" && item.storageKey) return `/api/drive-image/${item.storageKey}`;
  return null;
}

function downloadUrl(item: GalleryItem): string | null {
  if (item.storageProvider === "gdrive" && item.storageKey) {
    return `/api/drive-image/${item.storageKey}?download=1`;
  }
  return null;
}

/**
 * ビューアの中で再生できるか。再生用コピー (非公開 R2 の 720p mp4) があるものだけ。
 * ブラウザは署名付き URL で R2 に直接 Range 要求するので、Vercel の関数は中継しない
 */
function inlinePlayable(item: GalleryItem, failed: Set<string>): boolean {
  return item.kind === "video" && !!item.playbackUrl && !failed.has(item.id);
}

function driveViewUrl(item: GalleryItem): string | null {
  if (item.storageProvider === "gdrive" && item.storageKey) {
    return `https://drive.google.com/file/d/${item.storageKey}/view`;
  }
  return null;
}

interface Zoom { s: number; x: number; y: number }
const NO_ZOOM: Zoom = { s: 1, x: 0, y: 0 };

type Mode = "idle" | "pending" | "swipe" | "dismiss" | "pan" | "pinch";

interface Gesture {
  mode: Mode;
  startX: number;
  startY: number;
  startT: number;
  lastX: number;
  lastY: number;
  lastT: number;
  vx: number;
  vy: number;
  startZoom: Zoom;
  pinchDist: number;
  pinchMidX: number;
  pinchMidY: number;
}

function newGesture(): Gesture {
  return {
    mode: "idle", startX: 0, startY: 0, startT: 0, lastX: 0, lastY: 0, lastT: 0, vx: 0, vy: 0,
    startZoom: NO_ZOOM, pinchDist: 0, pinchMidX: 0, pinchMidY: 0,
  };
}

/**
 * ギャラリーの全画面ビューア。
 * - 左右のスワイプで前後へ (指に付いてくる)。下 (上) へ引くと閉じる
 * - ピンチ・ダブルタップで拡大 (ビューアの中だけ。ページ全体は拡大しない)。拡大したら原寸に差し替える
 * - 1 回タップで上下の帯 (ボタン類) を隠す / 出す
 * - 戻る (Android の戻る・スワイプバック) で閉じる。履歴は開く側 (gallery-grid) が積む
 * - 再生用コピーのある動画はその場で再生する。タップで再生 / 一時停止、シークは下の帯 (指の操作の外) で行う。
 *   ほかの写真へ送ったら止める (今の 1 枚にしか <video> を置かない)
 * - 再生している間は上下の帯・前後のボタンをすべて隠し、動画だけを見せる。どこをタップしても一時停止して帯を戻す
 *   (最後まで再生したときも戻す)。左右の送り・下に引いて閉じるは再生中もそのまま使える。
 *   拡大したまま再生していても、タップは一時停止になる (止めてからダブルタップで戻す)。PC は Space / K でも止める。
 *   iOS の全画面プレイヤー (webkitEnterFullscreen) は使わない。スワイプで次へ送れなくなるため
 */
export function GalleryViewer({
  items,
  index,
  onIndexChange,
  onClose,
  onNearEnd,
  editableDossiers,
  onNotNina,
}: {
  items: GalleryItem[];
  index: number;
  onIndexChange: (i: number) => void;
  onClose: () => void;
  /** 最後の数枚に来たら続きを読む */
  onNearEnd: () => void;
  editableDossiers: EditableDossier[];
  /** 「坂井新奈は写っていない」。渡さなければボタンを出さない (編集できない人) */
  onNotNina?: (item: GalleryItem, scope: NotNinaScope) => void;
}) {
  const item = items[index];
  const [uiVisible, setUiVisible] = useState(true);
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM);
  const [dx, setDx] = useState(0);
  const [dy, setDy] = useState(0);
  const [animating, setAnimating] = useState(false);
  const [closing, setClosing] = useState(false);
  /** 原寸を取りに行く・取った写真の id */
  const [fullWanted, setFullWanted] = useState<Set<string>>(() => new Set());
  const [fullLoaded, setFullLoaded] = useState<Set<string>>(() => new Set());
  const [natural, setNatural] = useState<Record<string, { w: number; h: number }>>({});
  const [vp, setVp] = useState({ w: 0, h: 0 });
  /** 再生が始まった動画 (それまではサムネイルを見せておく) と、再生できなかった動画 */
  const [videoShown, setVideoShown] = useState<string | null>(null);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoFailed, setVideoFailed] = useState<Set<string>>(() => new Set());
  /** 再生の途中で読み込みを待っている (帯を隠している間はシークバーの「…」が見えないので、真ん中に出す) */
  const [videoWaiting, setVideoWaiting] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const g = useRef<Gesture>(newGesture());
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sliding = useRef(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // ハンドラから最新の値を読む (pointermove ごとに作り直さない)
  const state = useRef({ index, zoom, dx, dy, vp, count: items.length });
  state.current = { index, zoom, dx, dy, vp, count: items.length };

  const hasPrev = index > 0;
  const hasNext = index < items.length - 1;

  // 画面の大きさ (回転・アドレスバーの出入りで変わる)
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setVp({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 裏のページを動かさない
  useEffect(() => {
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prev;
      document.body.style.overflow = "";
      if (tapTimer.current) clearTimeout(tapTimer.current);
      if (animTimer.current) clearTimeout(animTimer.current);
    };
  }, []);

  // 開いたら閉じるボタンにフォーカスする (Tab で裏の一覧に抜けにくくする)。閉じたら開く前の場所に戻す
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeButtonRef.current?.focus({ preventScroll: true });
    return () => prev?.focus?.({ preventScroll: true });
  }, []);

  // 写真を替えたら拡大を戻す。動画は前の 1 枚の <video> が外れるので止まる
  // (描く前に戻す。次の 1 枚に前の動画の「読み込み中」が一瞬出ないように)
  useLayoutEffect(() => {
    setZoom(NO_ZOOM);
    setVideoShown(null);
    setVideoPlaying(false);
    setVideoWaiting(false);
  }, [index]);

  /** タップで再生 / 一時停止。play() は指を離したその場で呼ぶ (iOS は遅らせると音付きで再生させない) */
  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) {
      v.play().catch(() => {
        // 自動再生の制限などで断られたら、帯を戻してもう一度タップしてもらう
        setVideoPlaying(false);
        setUiVisible(true);
      });
    } else {
      v.pause();
    }
  }, []);

  // 続きの読み込みと、前後 2 枚のサムネイルの先読み (R2 のものだけ。中継の転送量を増やさない)
  useEffect(() => {
    if (index >= items.length - 4) onNearEnd();
    for (const k of [index + 2, index - 2, index + 3]) {
      const it = items[k];
      if (it && isR2Thumb(it)) {
        const img = new Image();
        img.decoding = "async";
        img.src = it.thumbnailUrl!;
      }
    }
  }, [index, items, onNearEnd]);

  /** 送っている途中の 1 枚。次の操作が来たらすぐに送り終えて、そこから数える */
  const pendingTarget = useRef<number | null>(null);
  const finishSlide = useCallback(() => {
    const t = pendingTarget.current;
    if (t === null) return;
    if (animTimer.current) clearTimeout(animTimer.current);
    pendingTarget.current = null;
    sliding.current = false;
    setAnimating(false);
    setDx(0);
    setZoom(NO_ZOOM);
    state.current = { ...state.current, index: t, dx: 0, zoom: NO_ZOOM };
    onIndexChange(t);
  }, [onIndexChange]);

  const go = useCallback(
    (dir: 1 | -1) => {
      // 連打・キーの押しっぱなし: 前の送りを終えてから次へ (途中で消すと 1 枚も進まない)
      finishSlide();
      videoRef.current?.pause();
      const { index: i, count, vp: v } = state.current;
      const target = i + dir;
      if (target < 0 || target >= count) return;
      sliding.current = true;
      pendingTarget.current = target;
      setAnimating(true);
      setDx(-dir * (v.w + SLIDE_GAP));
      // 位置の基準が 1 枚ずれるのと同時に dx を 0 に戻すので、見た目は動かない
      animTimer.current = setTimeout(finishSlide, ANIM_MS);
    },
    [finishSlide]
  );

  const close = useCallback(() => {
    setClosing(true);
    if (animTimer.current) clearTimeout(animTimer.current);
    animTimer.current = setTimeout(onClose, 180);
  }, [onClose]);

  // キーボード (PC)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // 企画ピッカーの検索欄で打っている矢印キーで写真を送らない
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (e.key === "Escape") close();
      // 再生中は帯 (再生ボタン) が隠れるので、キーでも止められるようにする。ボタンの上の Space はボタンに任せる
      if ((e.key === " " || e.key === "k") && !t?.closest("button, a") && videoRef.current) {
        e.preventDefault();
        togglePlay();
      }
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close, go, togglePlay]);

  /** 今の写真が画面に収まったときの大きさ */
  const fitted = useCallback((id: string | undefined) => {
    const { vp: v } = state.current;
    const n = id ? natural[id] : undefined;
    if (!n || !v.w || !v.h) return { w: v.w, h: v.h };
    const r = Math.min(v.w / n.w, v.h / n.h);
    return { w: n.w * r, h: n.h * r };
  }, [natural]);

  /** 拡大した写真がはみ出さないように寄せる */
  const clampZoom = useCallback((z: Zoom, id: string | undefined): Zoom => {
    if (z.s <= 1) return NO_ZOOM;
    const s = Math.min(z.s, MAX_SCALE);
    const f = fitted(id);
    const { vp: v } = state.current;
    const mx = Math.max(0, (f.w * s - v.w) / 2);
    const my = Math.max(0, (f.h * s - v.h) / 2);
    return { s, x: Math.max(-mx, Math.min(mx, z.x)), y: Math.max(-my, Math.min(my, z.y)) };
  }, [fitted]);

  /** 画面に収めた今の写真 (動画) の上を指したか。大きさが分からないうちは全体を写真とみなす */
  function insideFitted(id: string, x: number, y: number): boolean {
    const f = fitted(id);
    const { cx, cy } = stageCenter();
    return Math.abs(x - cx) <= f.w / 2 && Math.abs(y - cy) <= f.h / 2;
  }

  const wantFull = useCallback((it: GalleryItem | undefined) => {
    if (!it || !fullUrl(it)) return;
    setFullWanted((prev) => (prev.has(it.id) ? prev : new Set(prev).add(it.id)));
  }, []);

  // ---- 指の操作 ----

  function stageCenter() {
    const r = stageRef.current!.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  }

  function onPointerDown(e: React.PointerEvent) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // 送っている途中に触ったら、送り終えた写真から操作を始める
    if (sliding.current) finishSlide();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const gs = g.current;
    if (pointers.current.size === 1) {
      Object.assign(gs, {
        mode: "pending" as Mode,
        startX: e.clientX, startY: e.clientY, startT: e.timeStamp,
        lastX: e.clientX, lastY: e.clientY, lastT: e.timeStamp, vx: 0, vy: 0,
        startZoom: state.current.zoom,
      });
      setAnimating(false);
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      Object.assign(gs, {
        mode: "pinch" as Mode,
        pinchDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        pinchMidX: (a.x + b.x) / 2,
        pinchMidY: (a.y + b.y) / 2,
        startZoom: state.current.zoom,
      });
      // 送りかけ・閉じかけの途中で 2 本目が来たら元に戻す
      setDx(0);
      setDy(0);
      if (tapTimer.current) clearTimeout(tapTimer.current);
      lastTap.current = null;
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const gs = g.current;
    const dt = Math.max(1, e.timeStamp - gs.lastT);
    // 速度は直近の動きを重めに混ぜる
    gs.vx = 0.6 * ((e.clientX - gs.lastX) / dt) + 0.4 * gs.vx;
    gs.vy = 0.6 * ((e.clientY - gs.lastY) / dt) + 0.4 * gs.vy;
    gs.lastX = e.clientX;
    gs.lastY = e.clientY;
    gs.lastT = e.timeStamp;

    const mx = e.clientX - gs.startX;
    const my = e.clientY - gs.startY;
    const { index: i, count } = state.current;

    if (gs.mode === "pinch" && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const z0 = gs.startZoom;
      // 1 倍より小さくは少しだけ (指を離すと戻る)
      const s = Math.max(0.7, Math.min(MAX_SCALE * 1.3, (z0.s * dist) / gs.pinchDist));
      const { cx, cy } = stageCenter();
      // 指の間にあった点が指の間に留まるように動かす
      const px = (gs.pinchMidX - cx - z0.x) / z0.s;
      const py = (gs.pinchMidY - cy - z0.y) / z0.s;
      setZoom({ s, x: midX - cx - s * px, y: midY - cy - s * py });
      if (s > 1.15) wantFull(items[i]);
      return;
    }

    if (gs.mode === "pending") {
      if (Math.hypot(mx, my) < 8) return;
      if (gs.startZoom.s > 1) gs.mode = "pan";
      else gs.mode = Math.abs(mx) > Math.abs(my) ? "swipe" : "dismiss";
    }

    if (gs.mode === "swipe") {
      const atEdge = (mx > 0 && i === 0) || (mx < 0 && i === count - 1);
      setDx(atEdge ? mx * 0.3 : mx);
    } else if (gs.mode === "dismiss") {
      setDy(my);
    } else if (gs.mode === "pan") {
      const z0 = gs.startZoom;
      setZoom({ s: z0.s, x: z0.x + mx, y: z0.y + my });
    }
  }

  function onPointerUp(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const gs = g.current;
    const { index: i, count, vp: v, zoom: z } = state.current;
    const id = items[i]?.id;

    if (gs.mode === "pinch") {
      // 指を 1 本ずつ離しても、はみ出し・縮みすぎはその場で戻す
      const settled = clampZoom(z, id);
      setAnimating(true);
      setZoom(settled);
      if (pointers.current.size === 0 || settled.s <= 1) {
        gs.mode = "idle";
      } else {
        // 1 本残ったら、残った指で動かせるようにする
        const [rest] = [...pointers.current.values()];
        Object.assign(gs, { mode: "pan" as Mode, startX: rest.x, startY: rest.y, startZoom: settled });
      }
      return;
    }
    if (pointers.current.size > 0) return;

    const mx = e.clientX - gs.startX;
    const my = e.clientY - gs.startY;
    const mode = gs.mode;
    gs.mode = "idle";

    if (mode === "swipe") {
      const dir: 1 | -1 | 0 =
        (mx < -v.w * SWIPE_DISTANCE_RATIO || gs.vx < -SWIPE_VELOCITY) && i < count - 1 ? 1
        : (mx > v.w * SWIPE_DISTANCE_RATIO || gs.vx > SWIPE_VELOCITY) && i > 0 ? -1
        : 0;
      if (dir !== 0) go(dir);
      else {
        setAnimating(true);
        setDx(0);
      }
      return;
    }
    if (mode === "dismiss") {
      if (Math.abs(my) > DISMISS_DISTANCE || Math.abs(gs.vy) > SWIPE_VELOCITY) close();
      else {
        setAnimating(true);
        setDy(0);
      }
      return;
    }
    if (mode === "pan") {
      setAnimating(true);
      setZoom(clampZoom(z, id));
      return;
    }
    const cur = items[i];
    // 再生中は帯が無いので、どこをタップしても (長押しでも) 一時停止して帯を戻す (ダブルタップは待たない)
    if (mode === "pending" && cur && inlinePlayable(cur, videoFailed) && videoPlaying) {
      lastTap.current = null;
      if (tapTimer.current) clearTimeout(tapTimer.current);
      videoRef.current?.pause();
      setUiVisible(true);
      return;
    }
    if (mode === "pending" && e.timeStamp - gs.startT < 400) {
      // 再生できる動画は、動画の上のタップならダブルタップを待たずにその場で再生 / 一時停止する。
      // 動画の外 (上下・左右の黒い所) のタップはこれまでどおり帯の出し入れ
      if (cur && inlinePlayable(cur, videoFailed) && z.s <= 1 && insideFitted(cur.id, e.clientX, e.clientY)) {
        lastTap.current = null;
        if (tapTimer.current) clearTimeout(tapTimer.current);
        // 再生が始まると帯は隠れる (showChrome)。止めたら onPause で戻る
        togglePlay();
        return;
      }
      handleTap(e.clientX, e.clientY, e.timeStamp);
    }
  }

  function onPointerCancel(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size > 0) return;
    g.current.mode = "idle";
    setAnimating(true);
    setDx(0);
    setDy(0);
    setZoom((z) => clampZoom(z, items[state.current.index]?.id));
  }

  function handleTap(x: number, y: number, t: number) {
    const prev = lastTap.current;
    if (prev && t - prev.t < DOUBLE_TAP_MS && Math.hypot(x - prev.x, y - prev.y) < 30) {
      // ダブルタップ: 叩いた所を中心に拡大 / 元に戻す
      lastTap.current = null;
      if (tapTimer.current) clearTimeout(tapTimer.current);
      setAnimating(true);
      const z = state.current.zoom;
      if (z.s > 1) {
        setZoom(NO_ZOOM);
      } else {
        const { cx, cy } = stageCenter();
        const s = DOUBLE_TAP_SCALE;
        const id = items[state.current.index]?.id;
        setZoom(clampZoom({ s, x: (x - cx) * (1 - s), y: (y - cy) * (1 - s) }, id));
        wantFull(items[state.current.index]);
      }
      return;
    }
    lastTap.current = { t, x, y };
    if (tapTimer.current) clearTimeout(tapTimer.current);
    tapTimer.current = setTimeout(() => {
      lastTap.current = null;
      setUiVisible((u) => !u);
    }, DOUBLE_TAP_MS);
  }

  function onWheel(e: React.WheelEvent) {
    // トラックパッドのピンチ (ctrl+wheel) だけを拡大に使う
    if (!e.ctrlKey) return;
    const { cx, cy } = stageCenter();
    const z = state.current.zoom;
    const s = Math.max(1, Math.min(MAX_SCALE, z.s * Math.exp(-e.deltaY / 100)));
    const px = (e.clientX - cx - z.x) / z.s;
    const py = (e.clientY - cy - z.y) / z.s;
    setAnimating(false);
    setZoom(clampZoom({ s, x: e.clientX - cx - s * px, y: e.clientY - cy - s * py }, item?.id));
    if (s > 1.15) wantFull(item);
  }

  // ctrl+wheel のページ拡大を止める (React の onWheel は passive なので preventDefault できない)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const stop = (e: WheelEvent) => { if (e.ctrlKey) e.preventDefault(); };
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);

  if (!item) return null;

  const dismissProgress = Math.min(1, Math.abs(dy) / (vp.h * 0.6 || 1));
  const bgOpacity = closing ? 0 : 1 - dismissProgress * 0.85;
  const transition = animating ? `transform ${ANIM_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)` : "none";
  const slideStep = vp.w + SLIDE_GAP;
  const full = fullUrl(item);
  /** 今の 1 枚の動画を再生している (読み込み中を含む)。帯をすべて隠して動画だけを見せる */
  const immersive = videoPlaying && inlinePlayable(item, videoFailed);
  const showChrome = uiVisible && !immersive && zoom.s <= 1 && dy === 0 && !closing;
  const pointerHandlers = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
  /** 動画を止めた・終わった・再生できなかったら情報とボタンを戻す */
  const onVideoStopped = () => {
    setVideoPlaying(false);
    setVideoWaiting(false);
    setUiVisible(true);
  };

  return (
    <div
      className="fixed inset-0 z-50 overscroll-none select-none"
      style={{ backgroundColor: `rgba(0,0,0,${bgOpacity})`, transition: closing ? "background-color 180ms" : undefined }}
      role="dialog"
      aria-modal="true"
      aria-label={item.title || "写真"}
    >
      {/* 写真の帯。左右はノッチ (横向き) を避ける。上下は縦長の写真・動画を画面いっぱいに出すため避けない */}
      <div
        ref={stageRef}
        className="absolute inset-y-0 left-[env(safe-area-inset-left)] right-[env(safe-area-inset-right)] overflow-hidden touch-none"
        {...pointerHandlers}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      >
        {[-1, 0, 1].map((off) => {
          const it = items[index + off];
          if (!it) return null;
          const isCurrent = off === 0;
          const z = isCurrent ? zoom : NO_ZOOM;
          const ty = isCurrent ? dy : 0;
          const scaleOut = isCurrent ? 1 - dismissProgress * 0.25 : 1;
          const src = isCurrent ? baseUrl(it) : it.thumbnailUrl ?? "";
          const fu = isCurrent ? fullUrl(it) : null;
          return (
            <div
              key={it.id}
              className="absolute inset-0 flex items-center justify-center will-change-transform"
              style={{
                transform: `translate3d(${off * slideStep + dx}px, ${ty}px, 0) scale(${scaleOut})`,
                transition: closing ? "transform 180ms, opacity 180ms" : transition,
                opacity: closing && isCurrent ? 0 : 1,
              }}
              aria-hidden={!isCurrent}
            >
              <div
                className="relative flex items-center justify-center w-full h-full"
                style={{
                  transform: `translate3d(${z.x}px, ${z.y}px, 0) scale(${z.s})`,
                  transition,
                }}
              >
                {src && (
                  <img
                    src={src}
                    alt={it.title}
                    draggable={false}
                    decoding="async"
                    className="max-w-full max-h-full object-contain pointer-events-none [-webkit-touch-callout:none]"
                    onLoad={(e) => {
                      const el = e.currentTarget;
                      setNatural((n) => (n[it.id] ? n : { ...n, [it.id]: { w: el.naturalWidth, h: el.naturalHeight } }));
                    }}
                  />
                )}
                {/* 原寸: サムネイルの上に重ね、届いたらふわっと差し替える */}
                {fu && fullWanted.has(it.id) && (
                  <img
                    src={fu}
                    alt=""
                    draggable={false}
                    decoding="async"
                    className="absolute max-w-full max-h-full object-contain pointer-events-none transition-opacity duration-300 [-webkit-touch-callout:none]"
                    style={{
                      opacity: fullLoaded.has(it.id) ? 1 : 0,
                      // サムネイルと同じ枠に収める (縦横比は同じなので重なる)
                      width: natural[it.id] ? fitted(it.id).w : undefined,
                      height: natural[it.id] ? fitted(it.id).h : undefined,
                    }}
                    onLoad={() => setFullLoaded((s) => new Set(s).add(it.id))}
                  />
                )}
                {/* 動画: サムネイルの上に重ね、再生が始まったら見せる (それまではサムネイルのまま) */}
                {isCurrent && inlinePlayable(it, videoFailed) && (
                  <video
                    key={it.id}
                    ref={videoRef}
                    src={it.playbackUrl!}
                    playsInline
                    preload="metadata"
                    className="absolute max-w-full max-h-full object-contain pointer-events-none"
                    style={{
                      opacity: videoShown === it.id ? 1 : 0,
                      width: natural[it.id] ? fitted(it.id).w : undefined,
                      height: natural[it.id] ? fitted(it.id).h : undefined,
                    }}
                    onPlay={() => setVideoPlaying(true)}
                    onPlaying={() => {
                      setVideoShown(it.id);
                      setVideoWaiting(false);
                    }}
                    onWaiting={() => setVideoWaiting(true)}
                    onPause={onVideoStopped}
                    // 最後まで再生したときに pause が来ないブラウザもあるので ended でも戻す
                    onEnded={onVideoStopped}
                    onError={() => {
                      // 署名の期限切れ・コピーが消えた: Drive で再生に戻す (帯の「Drive で再生」を見せる)
                      onVideoStopped();
                      setVideoShown(null);
                      setVideoFailed((s) => new Set(s).add(it.id));
                    }}
                  />
                )}
                {isCurrent && videoPlaying && (videoShown !== it.id || videoWaiting) && (
                  <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <Loader2 size={36} className="animate-spin text-white/80" />
                  </span>
                )}
                {it.kind === "video" && isCurrent && !videoPlaying && (
                  <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm">
                      <Play size={30} className="ml-1" />
                    </span>
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {/* 写真の帯の左右 (横向きのノッチの所)。ここから始めた指の操作も写真の帯と同じに扱う (ページの拡大もさせない) */}
      <div className="absolute inset-y-0 left-0 w-[env(safe-area-inset-left)] touch-none" {...pointerHandlers} />
      <div className="absolute inset-y-0 right-0 w-[env(safe-area-inset-right)] touch-none" {...pointerHandlers} />

      {/* 上の帯。隠している間は inert にして、見えないボタンにフォーカスが残らないようにする */}
      <div
        inert={!showChrome}
        className={`absolute top-0 inset-x-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/60 to-transparent pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))] pb-8 transition-opacity duration-200 ${
          showChrome ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <span className="pl-2 text-xs text-white/70 tabular-nums">
          {index + 1} / {items.length}
        </span>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={close}
          aria-label="閉じる"
          className="flex h-11 w-11 items-center justify-center rounded-full text-white/90 active:bg-white/20 [@media(hover:hover)]:hover:bg-white/10"
        >
          <X size={26} />
        </button>
      </div>

      {/* 前後 (PC) */}
      {hasPrev && (
        <button
          type="button"
          inert={!showChrome}
          onClick={() => go(-1)}
          aria-label="前へ"
          className={`hidden [@media(hover:hover)]:flex absolute left-3 top-1/2 -translate-y-1/2 h-12 w-12 items-center justify-center rounded-full text-white/60 hover:text-white hover:bg-white/10 transition-opacity ${showChrome ? "" : "opacity-0 pointer-events-none"}`}
        >
          <ChevronLeft size={32} />
        </button>
      )}
      {hasNext && (
        <button
          type="button"
          inert={!showChrome}
          onClick={() => go(1)}
          aria-label="次へ"
          className={`hidden [@media(hover:hover)]:flex absolute right-3 top-1/2 -translate-y-1/2 h-12 w-12 items-center justify-center rounded-full text-white/60 hover:text-white hover:bg-white/10 transition-opacity ${showChrome ? "" : "opacity-0 pointer-events-none"}`}
        >
          <ChevronRight size={32} />
        </button>
      )}

      {/* 下の帯。指を動かしている間 (1 秒に 60〜120 回描き直す) は描き直さないよう memo にしてある */}
      <InfoBar
        item={item}
        visible={showChrome}
        fullState={!full ? "none" : fullLoaded.has(item.id) ? "loaded" : fullWanted.has(item.id) ? "loading" : "idle"}
        onWantFull={wantFull}
        editableDossiers={editableDossiers}
        inlineVideo={inlinePlayable(item, videoFailed)}
        videoRef={videoRef}
        onTogglePlay={togglePlay}
        onNotNina={onNotNina}
      />
    </div>
  );
}

const InfoBar = memo(function InfoBar({
  item,
  visible,
  fullState,
  onWantFull,
  editableDossiers,
  inlineVideo,
  videoRef,
  onTogglePlay,
  onNotNina,
}: {
  item: GalleryItem;
  visible: boolean;
  fullState: "none" | "idle" | "loading" | "loaded";
  onWantFull: (item: GalleryItem) => void;
  editableDossiers: EditableDossier[];
  /** ビューアの中で再生している動画か (再生用コピーがあり、読み込みに失敗していない) */
  inlineVideo: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onTogglePlay: () => void;
  onNotNina?: (item: GalleryItem, scope: NotNinaScope) => void;
}) {
  const dl = downloadUrl(item);
  const drive = driveViewUrl(item);
  return (
    <div
      inert={!visible}
      className={`absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 via-black/50 to-transparent pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-12 pb-[max(1rem,env(safe-area-inset-bottom))] transition-opacity duration-200 ${
        visible ? "opacity-100" : "opacity-0 pointer-events-none"
      }`}
    >
      <p className="text-white text-sm font-medium line-clamp-2">{item.title || "(無題)"}</p>
      <p className="text-white/60 text-xs mt-0.5">{formatDate(item.canonicalDate ?? item.createdAt)}</p>
      {inlineVideo && <VideoControls key={item.id} videoRef={videoRef} onTogglePlay={onTogglePlay} />}
      <div className="flex flex-wrap items-center gap-2 mt-3">
        {item.kind === "video" && !inlineVideo && drive && (
          <a
            href={drive}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 bg-white text-slate-900 active:bg-white/80 text-sm font-medium rounded-full px-4 py-2"
          >
            <Play size={16} />
            Drive で再生
          </a>
        )}
        {item.clip && (
          <Link
            href={`/video-scenes/${item.assetId}?t=${Math.floor(item.clip.startSec)}`}
            // ビューアの分の履歴を置き換える (戻ったら一覧に戻る)
            replace
            className="inline-flex items-center gap-1.5 bg-white/15 active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25 text-white text-sm font-medium rounded-full px-4 py-2 transition-colors"
          >
            <Film size={16} />
            元動画を開く
          </Link>
        )}
        <Link
          href={`/assets/${item.assetId}`}
          // ビューアの分の履歴を詳細で置き換える (戻ったら一覧に戻る)
          replace
          className="inline-flex items-center gap-1.5 bg-white/15 active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25 text-white text-sm font-medium rounded-full px-4 py-2 transition-colors"
        >
          <ExternalLink size={16} />
          詳細
        </Link>
        {(fullState === "idle" || fullState === "loading") && (
          <button
            type="button"
            onClick={() => onWantFull(item)}
            disabled={fullState === "loading"}
            className="inline-flex items-center gap-1.5 bg-white/15 active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25 text-white text-sm font-medium rounded-full px-4 py-2 transition-colors disabled:opacity-60"
          >
            <ZoomIn size={16} />
            {fullState === "loading" ? "原寸を読み込み中…" : "原寸で見る"}
          </button>
        )}
        {dl && item.kind === "image" && (
          <a
            href={dl}
            download
            className="inline-flex items-center gap-1.5 bg-white/15 active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25 text-white text-sm font-medium rounded-full px-4 py-2 transition-colors"
          >
            <Download size={16} />
            保存
          </a>
        )}
        {onNotNina && <NotNinaButton key={`nn-${item.id}`} item={item} onNotNina={onNotNina} />}
        {editableDossiers.length > 0 && (
          <>
            <QuickAddToLastDossier
              key={`quick-${item.id}`}
              assetId={item.assetId}
              dossiers={editableDossiers}
              defaultCaption={item.title}
            />
            <AddToDossier
              // 写真を送ったら追加済みの表示を持ち越さない
              key={item.id}
              assetId={item.assetId}
              dossiers={editableDossiers}
              defaultCaption={item.title}
              size="md"
            />
          </>
        )}
      </div>
    </div>
  );
});

/**
 * 「坂井新奈は写っていない」。画像・動画は押したらすぐ外す (取り消しは一覧の下に出る)。
 * 切り抜きは「この切り抜きだけ」か「元動画ごと」を選ぶ
 */
function NotNinaButton({
  item,
  onNotNina,
}: {
  item: GalleryItem;
  onNotNina: (item: GalleryItem, scope: NotNinaScope) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const base = "inline-flex min-h-11 items-center gap-1.5 text-sm font-medium rounded-full px-4 py-2 transition-colors";
  const quiet = `${base} bg-white/15 text-white active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25`;
  if (item.clip && choosing) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onNotNina(item, "clip")}
          className={`${base} bg-rose-600 text-white active:bg-rose-700 [@media(hover:hover)]:hover:bg-rose-500`}
        >
          <EyeOff size={16} />
          この切り抜きだけ
        </button>
        <button type="button" onClick={() => onNotNina(item, "asset")} className={quiet}>
          元動画ごと
        </button>
        <button type="button" onClick={() => setChoosing(false)} className={quiet}>
          やめる
        </button>
      </span>
    );
  }
  return (
    <button type="button" onClick={() => (item.clip ? setChoosing(true) : onNotNina(item, "asset"))} className={quiet}>
      <EyeOff size={16} />
      写っていない
    </button>
  );
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m % 60).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * 動画の再生ボタン・シークバー・音。写真の帯 (指で送る・閉じる) の外に置き、シークの横なぞりで写真が送られないようにする。
 * 進み具合で描き直すのはこの部品だけ (下の帯全体は描き直さない)
 */
function VideoControls({
  videoRef,
  onTogglePlay,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onTogglePlay: () => void;
}) {
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [paused, setPaused] = useState(true);
  const [muted, setMuted] = useState(false);
  const [buffering, setBuffering] = useState(false);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const sync = () => {
      setT(v.currentTime);
      setDur(Number.isFinite(v.duration) ? v.duration : 0);
      setPaused(v.paused || v.ended);
      setMuted(v.muted);
    };
    const onWaiting = () => setBuffering(true);
    const onReady = () => setBuffering(false);
    sync();
    const events = ["timeupdate", "durationchange", "loadedmetadata", "play", "pause", "ended", "volumechange", "seeked"];
    for (const ev of events) v.addEventListener(ev, sync);
    v.addEventListener("waiting", onWaiting);
    v.addEventListener("playing", onReady);
    v.addEventListener("canplay", onReady);
    return () => {
      for (const ev of events) v.removeEventListener(ev, sync);
      v.removeEventListener("waiting", onWaiting);
      v.removeEventListener("playing", onReady);
      v.removeEventListener("canplay", onReady);
    };
  }, [videoRef]);

  return (
    <div className="flex items-center gap-2 mt-3 text-white">
      <button
        type="button"
        onClick={onTogglePlay}
        aria-label={paused ? "再生" : "一時停止"}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/15 active:bg-white/30 [@media(hover:hover)]:hover:bg-white/25"
      >
        {paused ? <Play size={18} className="ml-0.5" /> : <Pause size={18} />}
      </button>
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-white/80">{formatTime(t)}</span>
      <input
        type="range"
        min={0}
        max={dur || 0}
        step={0.1}
        value={Math.min(t, dur || 0)}
        disabled={!dur}
        onChange={(e) => {
          const v = videoRef.current;
          if (!v) return;
          v.currentTime = Number(e.target.value);
          setT(v.currentTime);
        }}
        aria-label="再生位置"
        className="h-1 min-w-0 flex-1 accent-white disabled:opacity-40"
      />
      <span className="w-10 shrink-0 text-xs tabular-nums text-white/60">
        {buffering && !paused ? "…" : formatTime(dur)}
      </span>
      <button
        type="button"
        onClick={() => {
          const v = videoRef.current;
          if (v) v.muted = !v.muted;
        }}
        aria-label={muted ? "音を出す" : "消音"}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full active:bg-white/20 [@media(hover:hover)]:hover:bg-white/10"
      >
        {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
      </button>
    </div>
  );
}
