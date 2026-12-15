import { NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { TWEET_INTERVAL_LABEL } from "@/lib/article-tweets/compose";
import { processArticleTweetQueue, type ProcessResult } from "@/lib/domain/article-tweets";
import { recordJobRun } from "@/lib/status/jobs";
import { ARTICLE_TWEET_JOB_KEY } from "@/lib/status/types";

export const maxDuration = 60;

const INTERVAL_SEC = 15 * 60;
const JOB_NAME = "記事の告知ツイート (15 分)";

function summarize(r: ProcessResult): string {
  switch (r.state) {
    case "unconfigured":
      return "X のトークンが未設定のため投稿しない (キューに並ぶだけ)";
    case "empty":
      return "投稿待ちなし";
    case "waiting":
      return `前の投稿から ${TWEET_INTERVAL_LABEL}待ち (次 ${new Date(r.nextAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}) / 待ち ${r.queued} 件`;
    case "not_live":
      return `サイトのビルド待ち / 待ち ${r.queued} 件`;
    case "posted":
      return `投稿 ${r.shortId} / 待ち ${r.queued} 件`;
    case "error":
      return `${r.shortId} の投稿に失敗 (${r.attempts} 回目${r.failed ? "・止めた" : ""}): ${r.message}`;
  }
}

/**
 * 新しい記事の告知ツイートのキューから 1 件出す (#463)。`vercel.json` の crons から 15 分ごと
 * (他の 15 分 cron と重ねない 5,20,35,50 分)。前の投稿から間隔を空ける・サイトに出てから出すのは
 * `processArticleTweetQueue` が判定する。`/status` に `cron.article_tweet` のハートビートを残す。
 */
export async function GET(request: Request) {
  const denied = authorizeCron(request);
  if (denied) return denied;

  const startedAt = Date.now();
  try {
    const r = await processArticleTweetQueue();
    const message = summarize(r);
    console.log(`[article-tweets] ${message}`);
    // 未設定のときも ok で残す (/status が「未報告」のまま残らないように。メッセージで未設定と分かる)
    await recordJobRun(ARTICLE_TWEET_JOB_KEY, {
      status: r.state === "error" ? "error" : "ok",
      message,
      count: r.state === "posted" ? 1 : 0,
      durationMs: Date.now() - startedAt,
      intervalSec: INTERVAL_SEC,
      name: JOB_NAME,
    }).catch((e) => console.error(`[article-tweets] ハートビートの記録に失敗: ${e instanceof Error ? e.message : e}`));
    return NextResponse.json(r);
  } catch (error) {
    console.error(`[article-tweets] ${error instanceof Error ? error.message : String(error)}`);
    await recordJobRun(ARTICLE_TWEET_JOB_KEY, {
      status: "error", message: "失敗しました (詳細は Vercel のログ)", durationMs: Date.now() - startedAt, intervalSec: INTERVAL_SEC, name: JOB_NAME,
    }).catch(() => {});
    return NextResponse.json({ error: "告知ツイートの処理に失敗しました" }, { status: 500 });
  }
}
