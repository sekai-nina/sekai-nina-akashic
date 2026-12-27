/// <reference types="next/image-types/global" />
import { cn } from "@/lib/utils";
import face36 from "./fitan-face-36.webp";
import face72 from "./fitan-face-72.webp";
import face108 from "./fitan-face-108.webp";

/** 画面の倍率に合う 1 枚だけが読み込まれる */
const FACE = `image-set(url("${face36.src}") 1x, url("${face72.src}") 2x, url("${face108.src}") 3x)`;

/**
 * ふぃたんの顔。ふぃたんを表す印はここだけに置く。
 *
 * 公開サイトの案内 AI (AiChat.astro) の丸と同じ見た目にする: public/fitan.webp と同じ絵の全体を切り抜かずに入れ、
 * 細い灰色の線で囲み、吹き出しの横の丸と同じ 36px で出す。
 *
 * 絵は、公開サイトの 320px の絵を 36px の 1・2・3 倍に縮めておいたもの。大きい絵をブラウザーに縮めさせると線がぼやける。
 * とくに背景の繰り返しが有効なまま (bg-no-repeat なし) だと、Chrome は間引いて縮め、1 倍の画面で線が点々に欠ける。
 * 出す大きさを変えるときは、絵も作り直す (`magick fitan.webp -filter Lanczos -resize 72x72 out.webp`。36px は色がにじむので `-define webp:lossless=true` も付ける)。
 *
 * 読み込めないときは下の「ふ」が見える。<img> だと壊れた画像の印が「ふ」に重なるブラウザーがあるので、背景で敷く。
 * 「ふ」の桃色は 1px 内側にとどめ、絵の縁ににじませない。
 * 名前は隣の文字が伝えるので、読み上げには出さない。
 */
export function FitanFace({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-pink-200 bg-clip-content p-px text-xs font-bold text-pink-900", className)}
    >
      ふ
      <span className="absolute inset-0 rounded-full border border-[rgba(45,74,82,0.12)] bg-cover bg-center bg-no-repeat bg-origin-border" style={{ backgroundImage: FACE }} />
    </span>
  );
}
