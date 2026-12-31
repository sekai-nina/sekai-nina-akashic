export interface Box { left: number; right: number; top: number; bottom: number }

/** 色とメモのすき間・画面の端との余白 */
const GAP = 6;
const EDGE = 8;

/**
 * メモを出す位置。色の行のすぐ上。上に入らなければ下、どちらにも入らなければ広いほうに寄せる。
 * 横は色の左端に合わせ、画面の端で切れないようずらす
 */
export function placeMemo(line: Box, size: { width: number; height: number }, view: Box): { left: number; top: number } {
  const left = Math.max(view.left + EDGE, Math.min(line.left, view.right - EDGE - size.width));
  const above = line.top - GAP - size.height;
  const below = line.bottom + GAP;
  if (above >= view.top + EDGE) return { left, top: above };
  if (below + size.height <= view.bottom - EDGE) return { left, top: below };
  const up = line.top - view.top > view.bottom - line.bottom;
  return { left, top: up ? view.top + EDGE : Math.max(view.top + EDGE, view.bottom - EDGE - size.height) };
}
