import { NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { recountEntries } from "@/lib/domain/dictionary-corpus";
import { recordJobRun } from "@/lib/status/jobs";
import { DICTIONARY_STATS_JOB_KEY } from "@/lib/status/types";

// 本人の文 (約 3,300 件・37 万字) を 1 回読み、項目ごとに正規表現で数える。数秒で終わる
export const maxDuration = 120;

const INTERVAL_SEC = 86_400;
const JOB_NAME = "辞典の数え直し (毎日)";

/**
 * 坂井新奈辞典の項目の回数・はじめて・見つかった使用例・関連する記事を数え直す (docs/nina-dictionary-design.md)。
 * `vercel.json` の crons から毎日 1 回。新しいブログ・トークを数えに入れる
 */
export async function GET(request: Request) {
  const denied = authorizeCron(request);
  if (denied) return denied;
  const startedAt = Date.now();
  try {
    const n = await recountEntries();
    console.log(`[dictionary-stats] 項目 ${n} 件を数え直した`);
    await recordJobRun(DICTIONARY_STATS_JOB_KEY, {
      status: "ok", message: `項目 ${n} 件を数え直した`, count: 0, durationMs: Date.now() - startedAt, intervalSec: INTERVAL_SEC, name: JOB_NAME,
    }).catch((e) => console.error(`[dictionary-stats] ハートビートの記録に失敗: ${e instanceof Error ? e.message : e}`));
    return NextResponse.json({ recounted: n });
  } catch (error) {
    console.error(`[dictionary-stats] ${error instanceof Error ? error.message : String(error)}`);
    await recordJobRun(DICTIONARY_STATS_JOB_KEY, {
      status: "error", message: "失敗しました (詳細は Vercel のログ)", durationMs: Date.now() - startedAt, intervalSec: INTERVAL_SEC, name: JOB_NAME,
    }).catch(() => {});
    return NextResponse.json({ error: "辞典の数え直しに失敗しました" }, { status: 500 });
  }
}
