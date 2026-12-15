import { NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { recordJobRun } from "@/lib/status/jobs";
import { VERCEL_TRANSFER_JOB_KEY } from "@/lib/status/types";
import { fetchTransferByRoute, judgeTransfer, previousJstDay, vercelTransferConfig } from "@/lib/status/vercel-transfer";

export const maxDuration = 120;

const INTERVAL_SEC = 24 * 3600;
const JOB_NAME = "Vercel の転送量 (毎日)";

/**
 * 前の日 (JST) の Vercel の Fast Origin Transfer を経路ごとに取り、上限 (1 GB/日) を超えたら `/status` を error にする。
 * Discord への通知は `/api/cron/status` が error を見て出す。`vercel.json` の crons から毎日 01:40 JST。
 * 設定が無いときも error にする (見張れていないことに気づけるように)。
 */
export async function GET(request: Request) {
  const denied = authorizeCron(request);
  if (denied) return denied;

  const startedAt = Date.now();
  const record = (status: "ok" | "error", message: string) =>
    recordJobRun(VERCEL_TRANSFER_JOB_KEY, {
      status, message, durationMs: Date.now() - startedAt, intervalSec: INTERVAL_SEC, name: JOB_NAME,
    }).catch((e) => console.error(`[vercel-transfer] ハートビートの記録に失敗: ${e instanceof Error ? e.message : e}`));

  const config = vercelTransferConfig();
  if (!config) {
    await record("error", "VERCEL_API_TOKEN / VERCEL_TEAM_ID / VERCEL_PROJECT_ID が未設定で、転送量を見張れていません");
    return NextResponse.json({ error: "未設定" }, { status: 503 });
  }
  const day = previousJstDay(new Date());
  try {
    const rows = await fetchTransferByRoute(config, day.start, day.end);
    const result = judgeTransfer(rows, day.label);
    console.log(`[vercel-transfer] ${result.message}`);
    await record(result.over ? "error" : "ok", result.message);
    return NextResponse.json({ day: day.label, ...result, routes: rows.slice(0, 10) });
  } catch (error) {
    console.error(`[vercel-transfer] ${error instanceof Error ? error.message : String(error)}`);
    await record("error", "転送量の取得に失敗しました (詳細は Vercel のログ)");
    return NextResponse.json({ error: "転送量の取得に失敗しました" }, { status: 500 });
  }
}
