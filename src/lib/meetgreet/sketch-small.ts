/**
 * スケッチの小さい版。原本 (PNG、1 枚 1〜2.4MB) は、作り直しの参照・公開サイト・大きく見る画面で使うのでそのまま残し、
 * 並べて見せる所だけ、隣に置いた WebP (`….png` → `…-s.webp`) を読む。DB には持たない (名前で決まる)。
 *
 * DB も sharp も触らない (画面からも読む)。作るのは `sketch-store.ts`。
 */

/** AI の候補・手元の絵・画風の見本 */
const SKETCH_PNG = /((?:^|\/)(?:(?:meetgreet|live)\/[^/?#]+\/sketch|meetgreet\/style-reference)\/[^/?#]+)\.png$/;

/** R2 の key か公開 URL から、小さい版のものを返す。スケッチでなければ null */
export function smallSketch(keyOrUrl: string): string | null {
  return SKETCH_PNG.test(keyOrUrl) ? keyOrUrl.replace(SKETCH_PNG, "$1-s.webp") : null;
}
