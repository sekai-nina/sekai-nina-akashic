import { MAX_INPUT_BOUND, MAX_MODEL_CALLS, MAX_OUTPUT_TOKENS } from "./config";

/**
 * ふぃたんのペーンの費用の計算 (純粋関数)。単位は 100 万分の 1 ドル (整数) で、端数は必ず切り上げる。
 *
 * `/costs` の単価表 (`lib/costs/pricing.ts`) はキャッシュへの書き込みと 10 万トークン超の単価を持たず、少し安く出る。
 * 上限で止めるための計算なので、ここは別に持つ。
 *
 * claude-haiku-5-5 の単価 (USD / 100 万トークン。2026-12-26 に公式の料金表で確認):
 *   入力 0.10 / 5 分キャッシュの書き込み 0.125 / キャッシュの読み出し 0.01 / 出力 0.50
 *   入力の合計が 10 万トークンを超えた回は、全部 5 倍
 * https://platform.claude.com/docs/en/about-claude/pricing
 */
const RATE = { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 } as const;
const LONG_PROMPT_TOKENS = 100_000;
const LONG_PROMPT_FACTOR = 5;

/** 道具の説明などのために API が足す分。公式の値 (数百トークン) に余裕を見る */
export const HIDDEN_INPUT_TOKENS = 1_500;

export interface CallUsage {
  input_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  output_tokens: number;
}

/** 1 回の呼び出しの実額 */
export function callCostMicroUsd(u: CallUsage): number {
  const write = u.cache_creation_input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  const factor = u.input_tokens + write + read > LONG_PROMPT_TOKENS ? LONG_PROMPT_FACTOR : 1;
  return Math.ceil(factor * (u.input_tokens * RATE.input + write * RATE.cacheWrite + read * RATE.cacheRead + u.output_tokens * RATE.output));
}

/**
 * これから送る 1 回が、いちばん高くついたときの額。入力は全部いちばん高い単価 (キャッシュの書き込み) とみなし、
 * 出力も上限まで使うとする。`inputBound` は実際のトークン数を下回らない見積もり (agent.ts が作る)
 */
export function worstCallCostMicroUsd(inputBound: number, maxOutputTokens: number = MAX_OUTPUT_TOKENS): number {
  const factor = inputBound > LONG_PROMPT_TOKENS ? LONG_PROMPT_FACTOR : 1;
  return Math.ceil(factor * (inputBound * RATE.cacheWrite + maxOutputTokens * RATE.output));
}

/** 1 回の頼みで使ってよい上限 = 始める前に押さえる額 (約 $0.11) */
export const RUN_LIMIT_MICRO_USD = MAX_MODEL_CALLS * worstCallCostMicroUsd(MAX_INPUT_BOUND);

export const MONTHLY_LIMIT_USD = 20;
/** これ以上使ったら知らせる */
export const WARN_PERCENT = 80;

/** 月の上限。`FITAN_MONTHLY_LIMIT_USD` では下げることしかできない (打ち間違いで上限が外れないように) */
export function monthlyLimitMicroUsd(raw: string | undefined = process.env.FITAN_MONTHLY_LIMIT_USD): number {
  const n = raw?.trim() ? Number(raw) : NaN;
  const usd = Number.isFinite(n) && n >= 0 ? Math.min(n, MONTHLY_LIMIT_USD) : MONTHLY_LIMIT_USD;
  return Math.floor(usd * 1_000_000);
}
