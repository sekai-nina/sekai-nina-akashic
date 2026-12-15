/**
 * 世界新奈の X アカウントとしてツイートする (#463)。POST /2/tweets を OAuth 1.0a で署名して叩く。
 *
 * 必要な環境変数 (どれか欠けたら未設定扱いで投稿しない):
 * - `X_API_KEY` / `X_API_KEY_SECRET`: 開発者アプリの Consumer Keys (権限は Read and Write)
 * - `X_ACCESS_TOKEN` / `X_ACCESS_TOKEN_SECRET`: 世界新奈のアカウントがそのアプリを許可して得たトークン
 *   (`pnpm cli:x-authorize` で取る。アプリは別アカウントのものなので Developer Portal では作れない)
 */
import { buildOAuth1Header, type OAuth1Credentials } from "./oauth1";

const TWEETS_URL = "https://api.x.com/2/tweets";

export function getPostCredentials(): Required<OAuth1Credentials> | null {
  const consumerKey = process.env.X_API_KEY?.trim();
  const consumerSecret = process.env.X_API_KEY_SECRET?.trim();
  const token = process.env.X_ACCESS_TOKEN?.trim();
  const tokenSecret = process.env.X_ACCESS_TOKEN_SECRET?.trim();
  if (!consumerKey || !consumerSecret || !token || !tokenSecret) return null;
  return { consumerKey, consumerSecret, token, tokenSecret };
}

export class XPostError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "XPostError";
  }
}

/** 1 件ツイートして ID を返す。失敗は XPostError (HTTP ステータスと X の返したメッセージ) */
export async function postTweet(creds: Required<OAuth1Credentials>, text: string): Promise<{ id: string }> {
  const res = await fetch(TWEETS_URL, {
    method: "POST",
    headers: {
      // JSON 本文は署名に入れない (OAuth 1.0a が署名するのはクエリとフォームだけ)
      Authorization: buildOAuth1Header(creds, { method: "POST", url: TWEETS_URL }),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as
    | { data?: { id?: string }; detail?: string; title?: string; errors?: { message?: string }[] }
    | null;
  if (!res.ok || !body?.data?.id) {
    const detail = body?.detail ?? body?.errors?.[0]?.message ?? body?.title ?? "";
    throw new XPostError(res.status, `X への投稿に失敗しました (HTTP ${res.status}${detail ? `: ${detail}` : ""})`);
  }
  return { id: body.data.id };
}

/** ツイートの URL。アカウント名は要らない (/i/web/status/ は誰のツイートでも開ける) */
export function tweetUrl(id: string): string {
  return `https://x.com/i/web/status/${id}`;
}
