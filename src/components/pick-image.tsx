import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 画像を選ぶ画面の 1 枚 (押すと選ぶ・外す)。選択中の見た目はここだけで決める。
 * - 選択中: 青い枠 + 白いすき間 + 左上の青い丸に白いチェック。未選択: 枠なし + 白い縁の空の丸
 * - 枠は画像の内側に重ねる。選んでも並びが動かず、隣の枠ともぶつからない
 * - キーボードの枠は画像の外側のオレンジの点線。選択中の枠 (内側の青い実線) と見間違えない
 * 上に重ねるボタンは、左上 (丸) を空けて、この部品の兄弟として置く
 */
export function PickImage({
  on,
  onToggle,
  label,
  title,
  large = false,
  className,
  children,
}: {
  on: boolean;
  onToggle: () => void;
  /** 読み上げ名。選んでいるかは aria-pressed が伝えるので、書かない */
  label: string;
  title?: string;
  /** 大きく並べる画面 (丸も大きくする) */
  large?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={title}
      onClick={onToggle}
      className={cn(
        "relative block w-full overflow-hidden rounded-lg outline-offset-2 outline-orange-600 focus-visible:outline-2 focus-visible:outline-dashed",
        className
      )}
    >
      {children}
      {on && (
        <span aria-hidden className="absolute inset-0 rounded-[inherit] border-4 border-blue-600">
          {/* 枠と画像の間の白いすき間 */}
          <span className="absolute inset-0 rounded-[4px] border-2 border-white" />
        </span>
      )}
      <span
        aria-hidden
        className={cn(
          // 外側の薄い影は、白い写真でも丸の縁が見えるように
          "absolute left-1 top-1 flex items-center justify-center rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(15_23_42/0.4)]",
          large ? "h-8 w-8" : "h-6 w-6",
          on ? "bg-blue-600 text-white" : "bg-slate-900/15"
        )}
      >
        {on && <Check size={large ? 20 : 16} strokeWidth={4} />}
      </span>
    </button>
  );
}
