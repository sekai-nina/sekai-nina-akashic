import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 選択中の青い枠。`relative` の入れ物の最後に置く。
 * 内側に重ねるので、選んでも並びが動かず、隣の枠ともぶつからない
 */
export function PickFrame() {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] border-4 border-blue-600">
      {/* 枠と中身の間の白いすき間 */}
      <span className="absolute inset-0 rounded-[4px] border-2 border-white" />
    </span>
  );
}

const MARK_SIZES = { small: ["h-4 w-4", 11], normal: ["h-6 w-6", 16], large: ["h-8 w-8", 20] } as const;

/** 選択中 = 青い丸に白いチェック / 未選択 = 空の丸。`onPhoto` は写真の上に重ねるとき */
export function PickMark({ on, size = "normal", onPhoto = false, className }: { on: boolean; size?: keyof typeof MARK_SIZES; onPhoto?: boolean; className?: string }) {
  const [box, icon] = MARK_SIZES[size];
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full border-2",
        box,
        // 外側の薄い影は、白い写真でも丸の縁が見えるように
        onPhoto && "border-white shadow-[0_0_0_1px_rgb(15_23_42/0.4)]",
        !onPhoto && (on ? "border-blue-600" : "border-slate-400"),
        on ? "bg-blue-600 text-white" : onPhoto ? "bg-slate-950/15" : "bg-white",
        className
      )}
    >
      {on && <Check size={icon} strokeWidth={4} />}
    </span>
  );
}

/**
 * 文だけの素材を選ぶ 1 行 (押すと選ぶ・外す)。見た目は画像 (`PickImage`) と同じ青い枠と丸。
 * `children` がボタンの中身。続きを読むなどの別のボタンは、ボタンの中に置けないので `below` に渡す
 */
export function PickRow({ on, onToggle, className, children, below }: { on: boolean; onToggle: () => void; className?: string; children: React.ReactNode; below?: React.ReactNode }) {
  return (
    <div className={cn("relative rounded-md", on && "bg-blue-50", className)}>
      <button
        type="button"
        aria-pressed={on}
        onClick={onToggle}
        className="flex min-h-11 w-full items-start gap-2.5 rounded-[inherit] px-3 py-2.5 text-left -outline-offset-2 outline-orange-600 focus-visible:outline-2 focus-visible:outline-dashed"
      >
        <PickMark on={on} />
        <span className="min-w-0 flex-1">{children}</span>
      </button>
      {below}
      {on && <PickFrame />}
    </div>
  );
}

/** 選んだ数。一覧を送っても見えるように上に残す */
export function PickCount({ children, note }: { children: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="sticky top-0 z-10 mb-2 flex flex-wrap items-baseline justify-between gap-x-3 rounded-md border border-slate-200 bg-white px-2.5 py-1.5">
      <span role="status" className="text-sm font-semibold tabular-nums text-slate-900">
        {children}
      </span>
      {note && <span className="text-[0.72rem] text-slate-500">{note}</span>}
    </div>
  );
}

/**
 * 画像を選ぶ画面の 1 枚 (押すと選ぶ・外す)。選択中の見た目はこのファイルだけで決める。
 * - 選択中: 青い枠 + 白いすき間 + 左上の青い丸に白いチェック。未選択: 枠なし + 白い縁の空の丸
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
      {on && <PickFrame />}
      <PickMark on={on} onPhoto size={large ? "large" : "normal"} className="absolute left-1 top-1" />
    </button>
  );
}
