/**
 * 記事の告知ツイートのキュー (#463)。
 *
 * - 記事が初めて公開状態 (draft でも unlisted でもない) で push されたら `enqueueArticleTweets` で queued に入る
 *   (`pushDirtyArticles` が push の後に呼ぶ)。1 記事 1 行なので、行がある記事はもう入らない
 * - `/api/cron/article-tweets` (15 分ごと) が `processArticleTweetQueue` で古い順に 1 件出す。
 *   前の投稿から 3 時間空ける。サイトに記事ページが出てから (URL が 200 を返してから) 出す
 * - 成功・失敗は Discord (`DISCORD_TWEET_WEBHOOK_URL`) に流す。失敗が残っていれば /status に出る
 *
 * ArticleTweet / Article は非保護テーブルなので素の prisma でよい。
 */
import { Prisma, type ArticleTweetStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  MAX_TWEET_ATTEMPTS,
  SITE_WAIT_LIMIT_MS,
  TWEET_INTERVAL_MS,
  articleSiteUrl,
  canPostNow,
  siteCheckUrls,
  composeTweetText,
  nextPostAllowedAt,
  validateTweetText,
} from "@/lib/article-tweets/compose";
import { postDiscordWebhook } from "@/lib/status/discord";
import { XPostError, getPostCredentials, postTweet, tweetUrl } from "@/lib/x/post";

/** posting のままこれだけたった行は、投稿できたか分からないとして failed にする */
const POSTING_STALE_MS = 10 * 60 * 1000;
/** 1 回の cron でサイトの公開を確かめる件数の上限 (先頭がまだ出ていなくても後ろを出せるように) */
const CANDIDATE_LIMIT = 5;
/** サイトの確認 1 件の待ち時間。5 件を並べて確かめるので、cron の上限 (60 秒) に投稿の時間を残す */
const SITE_CHECK_TIMEOUT_MS = 5_000;
/** 投稿済み・取り消しを画面に出す件数 */
const DONE_LIST_LIMIT = 50;
/** キューに入った後で非公開にされたときの印。公開し直して push したらキューに戻す */
const AUTO_CANCEL_MESSAGE = "記事が非公開になったので取り消しました";

/** 公開状態で push したら告知の順番待ちに入る記事か (下の `enqueueArticleTweets` と同じ条件。確認カードに先に出す) */
export function willTweet(a: { unlisted: boolean; tweet: { status: ArticleTweetStatus; lastError: string } | null }): boolean {
  if (a.unlisted) return false;
  return !a.tweet || (a.tweet.status === "canceled" && a.tweet.lastError === AUTO_CANCEL_MESSAGE);
}

async function lastPostedAt(): Promise<Date | null> {
  const last = await prisma.articleTweet.findFirst({
    where: { status: "posted", postedAt: { not: null } },
    orderBy: { postedAt: "desc" },
    select: { postedAt: true },
  });
  return last?.postedAt ?? null;
}

/**
 * push した記事のうち、公開状態で、まだ行が無いものを queued で入れる。入れた件数を返す。
 * 失敗しても push 自体は成功しているので、呼び出し側は例外を握ってログに残す
 */
export async function enqueueArticleTweets(articleIds: string[]): Promise<number> {
  if (!articleIds.length) return 0;
  const publicWhere = { id: { in: articleIds }, draft: false, unlisted: false };
  const [publicArticles, revived] = await Promise.all([
    prisma.article.findMany({ where: { ...publicWhere, tweet: null }, select: { id: true } }),
    // 投稿待ちの間に非公開にされて自動で取り消した告知は、公開し直したらキューに戻す (人が取り消したものは戻さない)
    prisma.articleTweet.updateMany({
      where: { status: "canceled", lastError: AUTO_CANCEL_MESSAGE, article: publicWhere },
      data: { status: "queued", lastError: "" },
    }),
  ]);
  if (!publicArticles.length) return revived.count;
  const r = await prisma.articleTweet.createMany({
    data: publicArticles.map((a) => ({ articleId: a.id })),
    skipDuplicates: true,
  });
  return r.count + revived.count;
}

async function notify(content: string): Promise<void> {
  const url = process.env.DISCORD_TWEET_WEBHOOK_URL?.trim();
  if (!url) return;
  await postDiscordWebhook(url, content).catch((e) =>
    console.error(`[article-tweets] Discord への通知に失敗: ${e instanceof Error ? e.message : e}`),
  );
}

/** サイトに記事ページが出ているか (Cloudflare Pages のビルドが終わったか) */
async function isLiveOnSite(shortId: string): Promise<boolean> {
  const nonce = String(Date.now());
  const results: string[] = [];
  // sekai-nina.com が通らなければ pages.dev (同じデプロイ) で確かめる。どちらかが 200 なら出ている
  for (const url of siteCheckUrls(shortId, nonce)) {
    try {
      const res = await fetch(url, {
        method: "GET",
        cache: "no-store",
        signal: AbortSignal.timeout(SITE_CHECK_TIMEOUT_MS),
      });
      if (res.ok) return true;
      results.push(`${new URL(url).host} ${res.status}${res.headers.get("cf-mitigated") ? ` (cf-mitigated: ${res.headers.get("cf-mitigated")})` : ""}`);
    } catch (e) {
      results.push(`${new URL(url).host} ${e instanceof Error ? e.name : "error"}`);
    }
  }
  // 404 が続くのはビルド待ちで正常。それ以外 (403 など) が出ていたら取得が弾かれている
  console.log(`[article-tweets] ${shortId} はまだ見えない: ${results.join(" / ")}`);
  return false;
}

export type ProcessResult =
  | { state: "unconfigured" }
  | { state: "waiting"; nextAt: string; queued: number }
  | { state: "empty" }
  | { state: "not_live"; queued: number }
  | { state: "posted"; shortId: string; tweetId: string; queued: number }
  | { state: "error"; shortId: string; attempts: number; failed: boolean; message: string; queued: number };

function failureLine(title: string, shortId: string, message: string): string {
  return `❌ 告知ツイートを止めました: 「${title || shortId}」\n${message}\n→ Akashic の /articles/tweets で直して「もう一度」を押してください`;
}

/** キューから 1 件出す (15 分ごとの cron)。1 回の呼び出しで投稿を試すのは 1 件だけ */
export async function processArticleTweetQueue(now: Date = new Date()): Promise<ProcessResult> {
  const creds = getPostCredentials();
  if (!creds) return { state: "unconfigured" };

  // 前の回が投稿の途中で落ちた行。X に載ったかどうか分からないので、二重に出さないよう人に任せる
  const stale = await prisma.articleTweet.findMany({
    where: { status: "posting", updatedAt: { lt: new Date(now.getTime() - POSTING_STALE_MS) } },
    select: { id: true, article: { select: { shortId: true, title: true } } },
  });
  for (const s of stale) {
    const message = "投稿の途中で止まりました。X に出ているか確かめてください (出ていなければ「もう一度」)";
    await prisma.articleTweet.update({ where: { id: s.id }, data: { status: "failed", lastError: message } });
    await notify(failureLine(s.article.title, s.article.shortId, message));
  }

  const [lastAt, queued] = await Promise.all([
    lastPostedAt(),
    prisma.articleTweet.count({ where: { status: "queued" } }),
  ]);
  if (queued === 0) return { state: "empty" };
  if (!canPostNow(lastAt, now)) {
    return { state: "waiting", nextAt: nextPostAllowedAt(lastAt)!.toISOString(), queued };
  }

  const candidates = await prisma.articleTweet.findMany({
    where: { status: "queued" },
    orderBy: { createdAt: "asc" },
    take: CANDIDATE_LIMIT,
    select: {
      id: true,
      text: true,
      attempts: true,
      updatedAt: true,
      article: { select: { shortId: true, title: true, type: true, draft: true, unlisted: true } },
    },
  });
  // サイトの確認は並べる (1 件ずつだと 5 件 × 待ち時間で cron の上限を食う)
  const live = await Promise.all(
    candidates.map((c) => (c.article.draft || c.article.unlisted ? false : isLiveOnSite(c.article.shortId))),
  );

  for (const [i, c] of candidates.entries()) {
    const a = c.article;
    if (a.draft || a.unlisted) {
      // キューに入った後で非公開にされた。公開し直して push したら enqueueArticleTweets が戻す
      await prisma.articleTweet.update({
        where: { id: c.id },
        data: { status: "canceled", lastError: AUTO_CANCEL_MESSAGE },
      });
      continue;
    }
    if (!live[i]) {
      // 待ち時間はキューに入った (戻された) ときから数える。updatedAt は状態や文面を変えるたびに進む
      if (now.getTime() - c.updatedAt.getTime() > SITE_WAIT_LIMIT_MS) {
        const message = `サイトに記事ページが 24 時間出ませんでした (${articleSiteUrl(a.shortId)})`;
        await prisma.articleTweet.update({ where: { id: c.id }, data: { status: "failed", lastError: message } });
        await notify(failureLine(a.title, a.shortId, message));
      }
      continue;
    }

    const text = c.text ?? composeTweetText(a);
    const invalid = validateTweetText(text);
    if (invalid) {
      const r = await prisma.articleTweet.updateMany({
        where: { id: c.id, status: "queued" },
        data: { status: "failed", lastError: invalid },
      });
      if (r.count) await notify(failureLine(a.title, a.shortId, invalid));
      continue;
    }

    // 取り合い: 1 文の UPDATE で「まだ queued・文面が読んだときのまま・投稿中の行が無い・
    // 3 時間以内に投稿していない」を確かめて取る。cron が重なっても 2 件目は取れない (二重投稿と間隔破りを防ぐ)
    const cutoff = new Date(now.getTime() - TWEET_INTERVAL_MS);
    const claimed = await prisma.$executeRaw`
      UPDATE "ArticleTweet" SET "status" = 'posting', "updatedAt" = ${now}::timestamp(3)
      WHERE "id" = ${c.id}
        AND "status" = 'queued'
        AND "text" IS NOT DISTINCT FROM ${c.text}::text
        AND NOT EXISTS (
          SELECT 1 FROM "ArticleTweet" o
          WHERE o."status" = 'posting' OR (o."status" = 'posted' AND o."postedAt" > ${cutoff}::timestamp(3))
        )`;
    // 取れなかった = 別の回が動いている・人が触った。この回は何もしない
    if (claimed === 0) return { state: "not_live", queued };

    let tweetId: string;
    try {
      tweetId = (await postTweet(creds, text)).id;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // X がはっきり断った (4xx) ときだけ試し直す。時間切れ・通信エラー・5xx は X に載ったか分からないので、
      // 二重に出さないよう止めて人に見てもらう
      const definite = e instanceof XPostError && e.status >= 400 && e.status < 500;
      const attempts = c.attempts + 1;
      const failed = !definite || attempts >= MAX_TWEET_ATTEMPTS;
      const lastError = definite ? message : `${message} — X に出ているか確かめてください (出ていなければ「もう一度」)`;
      await prisma.articleTweet.update({
        where: { id: c.id },
        data: { status: failed ? "failed" : "queued", attempts, lastError },
      });
      await notify(
        failed
          ? failureLine(a.title, a.shortId, definite ? `${message} (${attempts} 回失敗)` : lastError)
          : `⚠️ 告知ツイートに失敗しました (${attempts}/${MAX_TWEET_ATTEMPTS} 回目。15 分後にもう一度試します): 「${a.title || a.shortId}」\n${message}`,
      );
      return { state: "error", shortId: a.shortId, attempts, failed, message, queued };
    }

    // ここから先の失敗は投稿の失敗ではない (X には載った)。行は posting のまま残り、10 分後に
    // 「X に出ているか確かめて」の failed になる (自動で出し直さない)
    await prisma.articleTweet.update({
      where: { id: c.id },
      data: { status: "posted", tweetId, postedAt: now, text, lastError: "" },
    });
    await notify(`🐦 告知ツイートを出しました: 「${a.title || a.shortId}」\n${tweetUrl(tweetId)}`);
    return { state: "posted", shortId: a.shortId, tweetId, queued: queued - 1 };
  }
  return { state: "not_live", queued };
}

// ---------------------------------------------------------------------------
// 画面 (/articles/tweets)
// ---------------------------------------------------------------------------

const LIST_SELECT = {
  id: true,
  status: true,
  text: true,
  attempts: true,
  lastError: true,
  tweetId: true,
  postedAt: true,
  createdAt: true,
  article: { select: { shortId: true, title: true, type: true } },
} satisfies Prisma.ArticleTweetSelect;

/** 画面に出す状態 (skipped は出さない) */
export type ListedTweetStatus = Exclude<ArticleTweetStatus, "skipped">;

export async function listArticleTweets() {
  const [waiting, done, lastAt] = await Promise.all([
    // 投稿待ち・止まったものは全部 (直したり取り消したりするため。並ぶのは高々数十件)
    prisma.articleTweet.findMany({
      where: { status: { in: ["queued", "posting", "failed"] } },
      orderBy: { createdAt: "asc" },
      select: LIST_SELECT,
    }),
    prisma.articleTweet.findMany({
      where: { status: { in: ["posted", "canceled"] } },
      orderBy: { updatedAt: "desc" },
      take: DONE_LIST_LIMIT,
      select: LIST_SELECT,
    }),
    lastPostedAt(),
  ]);
  const shape = (rows: typeof waiting) =>
    rows.map((r) => ({
      ...r,
      status: r.status as ListedTweetStatus,
      effectiveText: r.text ?? composeTweetText(r.article),
    }));
  return {
    waiting: shape(waiting),
    done: shape(done),
    nextPostAt: nextPostAllowedAt(lastAt),
    configured: getPostCredentials() != null,
  };
}

export class ArticleTweetStateError extends Error {}

/** 文面を直す。null で型どおりに戻す。投稿待ち・失敗のものだけ */
export async function updateArticleTweetText(id: string, text: string | null): Promise<void> {
  if (text != null) {
    const invalid = validateTweetText(text);
    if (invalid) throw new ArticleTweetStateError(invalid);
  }
  const r = await prisma.articleTweet.updateMany({
    where: { id, status: { in: ["queued", "failed"] } },
    data: { text },
  });
  if (r.count === 0) throw new ArticleTweetStateError("投稿待ちか失敗の告知だけ直せます");
}

/** 取り消す (投稿待ち・失敗のものだけ) */
export async function cancelArticleTweet(id: string): Promise<void> {
  const r = await prisma.articleTweet.updateMany({
    where: { id, status: { in: ["queued", "failed"] } },
    data: { status: "canceled" },
  });
  if (r.count === 0) throw new ArticleTweetStateError("投稿待ちか失敗の告知だけ取り消せます");
}

/** 失敗・取り消しをキューに戻す。並び順は元のまま (createdAt) */
export async function requeueArticleTweet(id: string): Promise<void> {
  const r = await prisma.articleTweet.updateMany({
    where: { id, status: { in: ["failed", "canceled"] } },
    data: { status: "queued", attempts: 0, lastError: "" },
  });
  if (r.count === 0) throw new ArticleTweetStateError("失敗か取り消しの告知だけ戻せます");
}

/** /status 用: 止まっている (failed) 告知 */
export async function listFailedArticleTweets(limit: number) {
  const [rows, count] = await Promise.all([
    prisma.articleTweet.findMany({
      where: { status: "failed" },
      orderBy: { updatedAt: "desc" },
      take: limit,
      select: { lastError: true, article: { select: { shortId: true, title: true } } },
    }),
    prisma.articleTweet.count({ where: { status: "failed" } }),
  ]);
  return { rows, count };
}
