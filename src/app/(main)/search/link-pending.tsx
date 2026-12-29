"use client";

import type { ReactNode } from "react";
import { useLinkStatus } from "next/link";
import { Loader2 } from "lucide-react";

/**
 * 押したリンクの行き先が届くまで、文字に重ねて回る印を出す。`<Link>` の中に置く。
 * 結果は届くまで前のページのままなので、これが無いと押せたかどうか分からない (`NavigationProgress` は同じパスの中では出ない)。
 * 文字は薄くするだけで幅は変えない (押すたびにボタンの位置がずれないように)
 */
export function LinkPending({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return (
    <span className="relative inline-block" aria-busy={pending}>
      <span className={pending ? "opacity-20" : undefined}>{children}</span>
      {pending && (
        <span className="absolute inset-0 flex items-center justify-center" role="status" aria-label="読み込み中">
          <Loader2 size={14} className="animate-spin" />
        </span>
      )}
    </span>
  );
}
