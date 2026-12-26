/// <reference types="next/image-types/global" />
import { cn } from "@/lib/utils";
import face from "./fitan-face.webp";

/**
 * ふぃたんの顔。ふぃたんを表す印はここだけに置く。
 *
 * 公開サイトの案内 AI (AiChat.astro) の丸と同じ見た目にする: public/fitan.webp と同じ絵の全体を切り抜かずに入れ、
 * 細い灰色の線で囲み、吹き出しの横の丸と同じ 36px で出す。
 * 読み込めないときは下の「ふ」が見える。<img> だと壊れた画像の印が「ふ」に重なるブラウザーがあるので、背景で敷く。
 * 名前は隣の文字が伝えるので、読み上げには出さない。
 */
export function FitanFace({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-pink-200 text-xs font-bold text-pink-900", className)}
    >
      ふ
      <span className="absolute inset-0 rounded-full border border-[rgba(45,74,82,0.12)] bg-cover bg-center" style={{ backgroundImage: `url("${face.src}")` }} />
    </span>
  );
}
