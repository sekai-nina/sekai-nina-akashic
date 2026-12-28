/**
 * X API の従量課金の目安と、1 回に取る件数の上限 (純粋。クライアント部品からも読むので、x-search.ts と分ける)。
 * 単価は 2026-12-29 に https://docs.x.com/x-api/getting-started/pricing で確認。同じものは同じ日 (UTC) に 1 回だけ数えられる
 */
export const X_POST_USD = 0.005;
const X_MEDIA_USD = 0.005;
const X_USER_USD = 0.01;
/** 件数だけ数える (`counts/all`) 1 リクエスト */
export const X_COUNT_USD = 0.01;
/** 1 件に付く画像の数。集めたレポ 2,080 件の平均 (2026-12) */
const MEDIA_PER_POST = 0.7;

/** ポストだけの額 (low) と、一緒に返る画像と投稿者も数えられたときの額 (high)。投稿者が数えられるかは文書に無い */
export function xReadUsd(posts: number): { low: number; high: number } {
  return { low: posts * X_POST_USD, high: posts * (X_POST_USD + X_USER_USD + X_MEDIA_USD * MEDIA_PER_POST) };
}

export const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * full-archive search の 1 回の収集で取るポスト数の上限。暴走と課金の上限。
 * recent 時代の 10 ページ × 100 件と同じ件数。500 件/ページなので 2 リクエスト。
 */
export const DEFAULT_ARCHIVE_MAX_TWEETS = 1000;
/** レポ収集の上限に指定できる最小の件数 (X が 1 回に返す最小) */
export const MIN_REPORT_FETCH = 10;
