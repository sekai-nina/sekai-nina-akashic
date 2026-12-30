import { markReturn, movedTo } from "@/lib/scroll-memory";

/**
 * 「戻る」「進む」を、Next が戻った先の画面を描く前に受ける (`src/components/scroll-keeper.tsx`)。
 * popstate を自分で聞くと、Chrome では登録した順に呼ばれ、Next が描き終わったあとになる
 */
export function onRouterTransitionStart(url: string, type: "push" | "replace" | "traverse"): void {
  if (type === "traverse") markReturn(url);
  else movedTo(url);
}
