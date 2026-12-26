import { TIERS, type FitanModel, type Tier } from "./config";

/**
 * ふぃたんのペーンの費用の計算 (純粋関数)。単位は 100 万分の 1 ドル (整数) で、端数は必ず切り上げる。
 *
 * `/costs` の単価表 (`lib/costs/pricing.ts`) はキャッシュへの書き込みと 10 万トークン超の単価を持たず、少し安く出る。
 * 上限で止めるための計算なので、ここは別に持つ。
 *
 * 単価は USD / 100 万トークン。2026-12-27 に公式の料金表で確認。
 * Haiku 5.5 は、入力の合計が 10 万トークンを超えた回は全部 5 倍。Sonnet 5.6 に長さの割り増しは無い
 * https://platform.claude.com/docs/en/about-claude/pricing
 */
const RATES: Record<FitanModel, { input: number; cacheWrite: number; cacheRead: number; output: number; longPromptFactor: number }> = {
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5, longPromptFactor: 5 },
  "claude-sonnet-5-6": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10, longPromptFactor: 1 },
};
const LONG_PROMPT_TOKENS = 100_000;

/** 道具の説明などのために API が足す分。公式の値 (数百トークン) に余裕を見る */
export const HIDDEN_INPUT_TOKENS = 1_500;

export interface CallUsage {
  input_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  output_tokens: number;
}

/** ネット検索 1 回の料金 ($10 / 1,000 回。2026-12-27 に公式の料金表で確認)。読んだ結果のトークン代は別にかかる */
export const WEB_SEARCH_MICRO_USD = 10_000;

/**
 * ネット検索 1 回のために押さえる額 = 検索の料金 + 結果を 10 万トークン読んだとき + 返事の上限。
 * 途中で切れて実額が分からない回も、この額を使ったことにする。
 * 結果の量は API の側では絞れない。10 万トークンを超えた回 (5 倍の単価) は押さえを超えるが、台帳には実額が載り、次の回から止まる
 */
export const WEB_HOLD_MICRO_USD = WEB_SEARCH_MICRO_USD + 14_000;

/** 1 回の呼び出しの実額 */
export function callCostMicroUsd(model: FitanModel, u: CallUsage): number {
  const rate = RATES[model];
  const write = u.cache_creation_input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  const factor = u.input_tokens + write + read > LONG_PROMPT_TOKENS ? rate.longPromptFactor : 1;
  return Math.ceil(factor * (u.input_tokens * rate.input + write * rate.cacheWrite + read * rate.cacheRead + u.output_tokens * rate.output));
}

/**
 * これから送る 1 回が、いちばん高くついたときの額。入力は全部いちばん高い単価 (キャッシュの書き込み) とみなし、
 * 出力も上限まで使うとする。`inputBound` は実際のトークン数を下回らない見積もり (agent.ts が作る)
 */
export function worstCallCostMicroUsd(tier: Tier, inputBound: number): number {
  const spec = TIERS[tier];
  const rate = RATES[spec.model];
  const factor = inputBound > LONG_PROMPT_TOKENS ? rate.longPromptFactor : 1;
  return Math.ceil(factor * (inputBound * rate.cacheWrite + spec.maxOutputTokens * rate.output));
}

/**
 * 1 回の頼みで使ってよい上限 = 始める前に押さえる額。
 * - light: 8 回とも最大だったときの額 (約 $0.11)
 * - write: 14 回とも最大なら $6 を超えるので、$0.60 で切る (実際は 1 回 $0.05〜0.3)。次の 1 回の最大額が残りに
 *   収まらなければ、その前で止める
 */
export const RUN_LIMIT_MICRO_USD: Record<Tier, number> = {
  light: TIERS.light.maxModelCalls * worstCallCostMicroUsd("light", TIERS.light.maxInputBound),
  write: 600_000,
};

export const MONTHLY_LIMIT_USD = 20;
/** これ以上使ったら知らせる */
export const WARN_PERCENT = 80;

/** 月の上限。`FITAN_MONTHLY_LIMIT_USD` では下げることしかできない (打ち間違いで上限が外れないように) */
export function monthlyLimitMicroUsd(raw: string | undefined = process.env.FITAN_MONTHLY_LIMIT_USD): number {
  const n = raw?.trim() ? Number(raw) : NaN;
  const usd = Number.isFinite(n) && n >= 0 ? Math.min(n, MONTHLY_LIMIT_USD) : MONTHLY_LIMIT_USD;
  return Math.floor(usd * 1_000_000);
}
