import { prismaInternal, type TransactionClient } from "@/lib/db";
import { toJstDateOnly } from "@/lib/utils";
import { MAX_ACTIVE_PER_USER, MAX_ACTIVE_TOTAL, RUN_LEASE_MS, type Tier } from "./config";
import { RUN_LIMIT_MICRO_USD, monthlyLimitMicroUsd } from "./cost";
import type { BudgetView } from "./types";

/**
 * 費用の台帳 (FitanLedger)。
 *
 * **始める前に、その回が使いうる最大額を押さえる。** 押さえた分も使ったものとして足すので、同時に頼まれても
 * 合計は上限を超えない。終わったら実額に直して、残りを返す。途中で落ちた回は直されないまま残り、
 * 押さえた額を全部使ったものとして数え続ける (多めに数える側に倒す)。
 */

export class FitanBusyError extends Error {
  constructor(readonly code: "busy" | "crowded" | "budget" | "budget_write", message: string) {
    super(message);
  }
}

/** JST の月 */
export function monthKey(now: Date): string {
  return toJstDateOnly(now)!.slice(0, 7);
}

/** 翌月 1 日 */
export function nextMonthStart(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

export function toBudgetView(usedMicroUsd: number, limitMicroUsd: number, month: string): BudgetView {
  return {
    percent: limitMicroUsd <= 0 ? 100 : Math.min(100, Math.floor((usedMicroUsd / limitMicroUsd) * 100)),
    usedUsd: usedMicroUsd / 1_000_000,
    limitUsd: limitMicroUsd / 1_000_000,
    exhausted: usedMicroUsd + RUN_LIMIT_MICRO_USD.light > limitMicroUsd,
    writeExhausted: usedMicroUsd + RUN_LIMIT_MICRO_USD.write > limitMicroUsd,
    resetsOn: nextMonthStart(month),
  };
}

type LedgerDb = Pick<TransactionClient, "$queryRaw">;

/** この月に使った額 (終わっていない・落ちた回は押さえた額で数える) */
async function usedInMonth(tx: LedgerDb, month: string): Promise<number> {
  const rows = await tx.$queryRaw<{ used: bigint | null }[]>`
    SELECT sum(CASE WHEN "settledAt" IS NULL THEN greatest("reservedMicroUsd", "spentMicroUsd") ELSE "spentMicroUsd" END)::bigint AS used
    FROM "FitanLedger" WHERE "month" = ${month}`;
  return Number(rows[0]?.used ?? 0);
}

export async function readBudget(tx: LedgerDb, now: Date = new Date()): Promise<BudgetView> {
  const month = monthKey(now);
  return toBudgetView(await usedInMonth(tx, month), monthlyLimitMicroUsd(), month);
}

/** /status 用。RLS をバイパスする接続で合計だけ読む */
export function readBudgetInternal(now: Date = new Date()): Promise<BudgetView> {
  return readBudget(prismaInternal as unknown as LedgerDb, now);
}

/**
 * 1 回分を押さえる。`withSession` の中で、FitanRun を作るのと同じトランザクションで呼ぶ。
 * 全体で 1 つの lock を取ってから数えるので、同時に来ても 2 件が同じ残りを見ることはない。
 */
export async function reserveRun(tx: TransactionClient, input: { runId: string; userId: string; tier: Tier; now?: Date }): Promise<void> {
  const now = input.now ?? new Date();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fitan-ledger'))`;
  const active = await tx.fitanLedger.findMany({ where: { settledAt: null, leaseUntil: { gt: now } }, select: { userId: true } });
  if (active.filter((a) => a.userId === input.userId).length >= MAX_ACTIVE_PER_USER) {
    throw new FitanBusyError("busy", "前の頼みがまだ終わっていません。終わるまで待つか「やめる」を押してください");
  }
  if (active.length >= MAX_ACTIVE_TOTAL) {
    throw new FitanBusyError("crowded", "ほかの人の頼みで混んでいます。少し待ってからもう一度頼んでください");
  }
  const month = monthKey(now);
  const left = monthlyLimitMicroUsd() - (await usedInMonth(tx, month));
  const reserve = RUN_LIMIT_MICRO_USD[input.tier];
  if (reserve > left) {
    if (RUN_LIMIT_MICRO_USD.light > left) throw new FitanBusyError("budget", "今月の分を使い切りました");
    throw new FitanBusyError("budget_write", "今月の残りが少ないので、本文を書く・直す頼みは受けられません。探す・企画に入れるは、まだ頼めます");
  }
  await tx.fitanLedger.create({
    data: { runId: input.runId, userId: input.userId, month, reservedMicroUsd: reserve, leaseUntil: new Date(now.getTime() + RUN_LEASE_MS) },
  });
}

/** 実額に直して、押さえた残りを返す */
export async function settleRun(tx: TransactionClient, runId: string, spentMicroUsd: number): Promise<void> {
  await tx.fitanLedger.updateMany({ where: { runId, settledAt: null }, data: { spentMicroUsd, settledAt: new Date() } });
}
