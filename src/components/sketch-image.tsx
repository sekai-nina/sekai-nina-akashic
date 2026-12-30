"use client";

import { useState, type ComponentProps } from "react";
import { smallSketch } from "@/lib/meetgreet/sketch-small";

/**
 * 並べて見せるスケッチ。小さい版 (`sketch-small.ts`) を読み、まだ無いものは原本に戻す。
 * スケッチでない URL はそのまま出す。大きく見る所では使わず、原本を読む
 */
export function SketchImage({ src, alt, ...rest }: Omit<ComponentProps<"img">, "src" | "alt" | "onError" | "ref"> & { src: string; alt: string }) {
  const [missing, setMissing] = useState<string | null>(null);
  const small = smallSketch(src);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      loading="lazy"
      decoding="async"
      {...rest}
      // 画面の部品が動き出す前に読み込みに失敗していると onError が来ないので、付いたときにも見る
      ref={(el) => {
        if (small && el?.complete && el.naturalWidth === 0 && el.getAttribute("src") === small) setMissing(src);
      }}
      src={small && missing !== src ? small : src}
      onError={() => small && setMissing(src)}
      alt={alt}
    />
  );
}
