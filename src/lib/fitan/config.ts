import type { ClearanceLevel } from "@prisma/client";
import { isAboveClearance } from "@/lib/classification";
import { MAX_EXTERNAL_AI_CLEARANCE } from "@/lib/meetgreet/config";

/**
 * 頼みの種類ごとのモデルと上限。単価は cost.ts と一緒に直す。
 *
 * - `light` … 短い操作と調べもの
 * - `write` … 作業台で本文を書く・直す
 */
export type Tier = "light" | "write";

export interface TierSpec {
  model: FitanModel;
  effort: "low" | "medium" | "high";
  /** 1 回の頼みで AI を呼ぶ回数の上限 */
  maxModelCalls: number;
  /** 1 回の返事の上限 (考える分を含む) */
  maxOutputTokens: number;
  /** AI に送る 1 回分の上限 (トークン。数え方は agent.ts の tokenBound) */
  maxInputBound: number;
}

export type FitanModel = "claude-haiku-5-5" | "claude-sonnet-5-6";

export const TIERS: Record<Tier, TierSpec> = {
  // Haiku は 10 万トークンを超えると単価が 5 倍になるので、必ずその手前で止める
  light: { model: "claude-haiku-5-5", effort: "low", maxModelCalls: 8, maxOutputTokens: 3_000, maxInputBound: 98_000 },
  write: { model: "claude-sonnet-5-6", effort: "medium", maxModelCalls: 14, maxOutputTokens: 10_000, maxInputBound: 150_000 },
};

/** 1 回の頼みでネットを検索する回数の上限 */
export const MAX_WEB_SEARCHES: Record<Tier, number> = { light: 3, write: 5 };

/** `/costs` の内訳に出る機能名 */
export const FITAN_FEATURE = "akashic.fitan_pane";

/** 道具の結果 1 つを AI に渡すときの上限 (文字) */
export const MAX_TOOL_RESULT_CHARS = 7_000;

/** 全体の時間の上限。関数の `maxDuration` (300 秒) の内側で必ず後片付けする */
export const RUN_DEADLINE_MS = 265_000;
/** ここを過ぎたら新しく調べさせず、今ある材料で書かせる */
export const RUN_WRAP_UP_MS = 140_000;
/** AI の返事 1 回の上限 */
export const MODEL_TIMEOUT_MS = 90_000;
/** これを過ぎても終わっていない回は、途中で落ちたとみなす */
export const RUN_LEASE_MS = 330_000;

export const MAX_ACTIVE_PER_USER = 1;
export const MAX_ACTIVE_TOTAL = 3;

/** 1 回の頼みで、聞かずに変えてよい件数。超える変更は確認カードにする */
export const MAX_CHANGES_PER_RUN = 20;
/** 1 回の頼みで出す確認カードの数 */
export const MAX_CARDS_PER_RUN = 3;
/** 確認カードを押せる時間 */
export const CARD_TTL_MS = 600_000;
export const UNDO_DAYS = 7;
export const THREAD_KEEP_DAYS = 90;

export interface FitanUser {
  id: string;
  role: string;
  clearance: string;
}

/** 使える人。段階 1 は admin (オーナー) だけ */
export function canUseFitan(user: { role: string }): boolean {
  return user.role === "admin";
}

/** ネットを検索できる人。検索の言葉が外に出るので、ペーンをほかの人に開いても admin だけのまま */
export function canSearchWeb(user: { role: string }): boolean {
  return user.role === "admin";
}

/** 旗とキーがそろっているか。旗を外して再デプロイすれば、入口ごと消える */
export function isFitanEnabled(): boolean {
  return process.env.FITAN_PANE_ENABLED === "1" && !!process.env.ANTHROPIC_API_KEY;
}

/**
 * 道具を動かすときの人。**頼んだ人の権限と、外部の AI に渡してよい上限 (internal) の低いほう**にする。
 * オーナーが頼んでも confidential 以上は読めず、変えられない
 */
export function toAiUser(user: FitanUser): FitanUser & { clearance: ClearanceLevel } {
  const clearance = isAboveClearance(user.clearance, MAX_EXTERNAL_AI_CLEARANCE) ? MAX_EXTERNAL_AI_CLEARANCE : user.clearance;
  return { id: user.id, role: user.role, clearance: clearance as ClearanceLevel };
}
