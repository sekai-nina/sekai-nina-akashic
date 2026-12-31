"use client";

import { useLayoutEffect, useRef, useState } from "react";

/**
 * Drive の再生画面 (`/preview`) の埋め込み。`src` は `drivePreviewHref`。親の大きさいっぱいに出す (親に position と高さが要る)。
 *
 * Drive は、枠が「横長・高さ 480px 以下・指で操作」のとき、操作ボタンの下に黒 90% の幕を敷き、再生中も消さない
 * (`@media (orientation:landscape) and (max-height:480px) and (pointer:coarse)`。2026-12-31 に確認)。
 * iPhone を横にするとこれに当たって映像が見えないので、枠を 490px の高さで作り、縮めて重ねる
 */
const SAFE_HEIGHT = 490;

export function DriveFrame({ src, title }: { src: string; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const { width, height } = el.getBoundingClientRect();
      const dark = height > 0 && width >= height && height < SAFE_HEIGHT && window.matchMedia("(pointer: coarse)").matches;
      setScale(dark ? height / SAFE_HEIGHT : 1);
    };
    fit();
    const seen = new ResizeObserver(fit);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  return (
    <div ref={box} className="absolute inset-0 overflow-hidden bg-black">
      <iframe
        src={src}
        title={title}
        allow="autoplay; fullscreen"
        allowFullScreen
        className="absolute left-0 top-0 max-w-none origin-top-left"
        style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: scale === 1 ? undefined : `scale(${scale})` }}
      />
    </div>
  );
}
