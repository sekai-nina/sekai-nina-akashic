/// <reference types="next/image-types/global" />
import { cn } from "@/lib/utils";
import face from "./fitan-face.webp";

/**
 * ふぃたんの顔。ふぃたんを表す印はここだけに置く。
 *
 * 絵は公開サイトの public/fitan.webp から、顔と花が入る 166px 四方 (左 31・上 43) を切り抜いて 128px にしたもの。
 * 読み込めないときは下の「ふ」が見える。<img> だと壊れた画像の印が「ふ」に重なるブラウザーがあるので、背景で敷く。
 * 名前は隣の文字が伝えるので、読み上げには出さない。
 */
export function FitanFace({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("relative flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-pink-200 text-xs font-bold text-pink-900 ring-1 ring-pink-300", className)}
    >
      ふ
      <span className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url("${face.src}")` }} />
    </span>
  );
}
