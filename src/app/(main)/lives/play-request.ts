/**
 * 一覧で曲の ▶ を押して移ったときだけ、着いた画面で続けて再生する。
 * URL を直接開いた・読み込み直したときは、押すまで動画を読み込まない (docs/live-songs.md)
 */
let asked = 0;

export function requestPlay() {
  asked = Date.now();
}

/** 頼まれていれば 1 度だけ true */
export function takePlayRequest(): boolean {
  const ok = Date.now() - asked < 15_000;
  asked = 0;
  return ok;
}
