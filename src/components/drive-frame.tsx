"use client";

import { Maximize, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import styles from "./drive-frame.module.css";

/**
 * Drive は、枠が「横長・高さ 480px 以下・指で操作」のとき、操作ボタンの下に黒 90% の幕を敷き、再生中も消さない
 * (`@media (orientation:landscape) and (max-height:480px) and (pointer:coarse)`。2026-12-31 に確認)。
 * iPhone を横にするとこれに当たって映像が見えないので、枠を 490px の高さで作り、縮めて重ねる
 */
const SAFE_HEIGHT = 490;
/**
 * 幅 480px 以下の枠では、大きいボタンが 2 段になって映像に重なる。640px なら 1 段に収まり、10 秒送りも残る
 * (2027-01-01 に幅 402〜871px で確認)。映像の下に出るには、高さも幅の 0.9 倍ほど要る
 */
const SAFE_WIDTH = 640;

/** 枠を何倍に縮めて重ねるか。指で操作する画面だけ */
export function driveScale(width: number, height: number): number {
  if (!width || !height) return 1;
  const landscape = width >= height * 1.3;
  return Math.min(1, landscape ? height / SAFE_HEIGHT : width / SAFE_WIDTH);
}

/**
 * Drive の再生画面 (`/preview`) の埋め込み。`src` は `drivePreviewHref`。親の大きさいっぱいに出す (親に position と高さが要る)。
 *
 * `wide` にすると、枠を画面いっぱいに広げる。iPhone には、動画でない要素を全画面にする手段が無く、Drive も全画面のボタンを出さないため。
 * 枠を作り直さないので、再生は続く。`turn` なら、縦に持ったときは横向きに回して出す (画面の向きを固定していても、横長の映像を大きく見られる)
 */
export function DriveFrame({ src, title, wide = false, turn = true, onClose }: { src: string; title: string; wide?: boolean; turn?: boolean; onClose?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // 回していても元の向きの幅と高さが要るので、getBoundingClientRect は使わない
    const fit = () => setScale(window.matchMedia("(pointer: coarse)").matches ? driveScale(el.clientWidth, el.clientHeight) : 1);
    fit();
    const seen = new ResizeObserver(fit);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const shut = useRef(onClose);
  shut.current = onClose;
  useEffect(() => {
    if (!wide) return;
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => e.key === "Escape" && shut.current?.();
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      before?.focus({ preventScroll: true });
    };
  }, [wide]);

  return (
    <div className={cn(styles.frame, wide && styles.wide, wide && turn && styles.turn)} data-wide={wide || undefined}>
      <div ref={box} className={styles.box}>
        <iframe
          src={src}
          title={title}
          allow="autoplay; fullscreen"
          allowFullScreen
          className="absolute left-0 top-0 max-w-none origin-top-left"
          style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: scale === 1 ? undefined : `scale(${scale})` }}
        />
      </div>
      {wide && (
        <button ref={close} type="button" className={styles.close} onClick={onClose} aria-label="全画面を閉じる">
          <X size={24} />
        </button>
      )}
    </div>
  );
}

/**
 * 「全画面」のボタンと、広げているか。Drive が自分の全画面ボタンを出す所 (PC・iPad・Android) では、ボタンは出ない。
 * ボタンは映像に重ねず、枠の外に置く
 */
export function useDriveWide(className = "btn-secondary"): { wide: boolean; close: () => void; button: ReactNode } {
  const [wide, setWide] = useState(false);
  const [needed, setNeeded] = useState(false);
  useEffect(() => setNeeded(!document.fullscreenEnabled), []);
  return {
    wide,
    close: () => setWide(false),
    button: needed && (
      <button type="button" className={className} onClick={() => setWide(true)}>
        <Maximize size={16} aria-hidden />
        全画面
      </button>
    ),
  };
}
