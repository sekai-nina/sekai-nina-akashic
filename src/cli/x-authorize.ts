/**
 * 世界新奈の X アカウントで開発者アプリを許可して、投稿用のアクセストークンを取る (#463)。
 *
 * 開発者アプリは別アカウントのものなので、Developer Portal の「Access Token」では世界新奈として
 * 投稿できない。OAuth 1.0a の PIN 方式 (oob) で、世界新奈がアプリを 1 回許可してトークンを受け取る。
 *
 * 前提: アプリの User authentication settings で App permissions = Read and Write
 *
 * 使い方:
 *   pnpm cli:x-authorize
 *   1. アプリの API Key / API Key Secret を聞かれるので貼る (環境変数 X_API_KEY / X_API_KEY_SECRET があればそれを使う)
 *   2. 出てきた URL を、世界新奈でログインしたブラウザで開いて「アプリにアクセスを許可」→ PIN をここに貼る
 *   3. X_ACCESS_TOKEN / X_ACCESS_TOKEN_SECRET が出るので Vercel (Production・Sensitive) に入れる
 *
 * DB には触らない。トークンはどこにも保存しない (画面に出すだけ)。
 */
import { createInterface } from "node:readline/promises";
import { buildOAuth1Header, type OAuth1Credentials } from "@/lib/x/oauth1";

const REQUEST_TOKEN_URL = "https://api.x.com/oauth/request_token";
const AUTHORIZE_URL = "https://api.x.com/oauth/authorize";
const ACCESS_TOKEN_URL = "https://api.x.com/oauth/access_token";

async function postForm(url: string, creds: OAuth1Credentials, extraOAuth: Record<string, string>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: buildOAuth1Header(creds, { method: "POST", url, extraOAuth }) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${url} が HTTP ${res.status} を返しました: ${text.slice(0, 300)}`);
  return new URLSearchParams(text);
}

async function main() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const consumerKey = process.env.X_API_KEY?.trim() || (await rl.question("API Key: ")).trim();
  const consumerSecret = process.env.X_API_KEY_SECRET?.trim() || (await rl.question("API Key Secret: ")).trim();
  if (!consumerKey || !consumerSecret) throw new Error("API Key と API Key Secret が要ります");

  const req = await postForm(REQUEST_TOKEN_URL, { consumerKey, consumerSecret }, { oauth_callback: "oob" });
  const token = req.get("oauth_token");
  const tokenSecret = req.get("oauth_token_secret");
  if (!token || !tokenSecret) throw new Error("request token を受け取れませんでした");

  console.log("\n世界新奈でログインしたブラウザで次の URL を開き、アクセスを許可してください:\n");
  console.log(`  ${AUTHORIZE_URL}?oauth_token=${encodeURIComponent(token)}\n`);
  const pin = (await rl.question("表示された PIN: ")).trim();
  rl.close();
  if (!/^\d+$/.test(pin)) throw new Error("PIN は数字です");

  const acc = await postForm(ACCESS_TOKEN_URL, { consumerKey, consumerSecret, token, tokenSecret }, { oauth_verifier: pin });
  const accessToken = acc.get("oauth_token");
  const accessSecret = acc.get("oauth_token_secret");
  if (!accessToken || !accessSecret) throw new Error("access token を受け取れませんでした");

  console.log(`\n許可したアカウント: @${acc.get("screen_name") ?? "?"} (このアカウントとして投稿します。世界新奈でなければやり直してください)\n`);
  console.log("Vercel の Production に Sensitive で入れてください:\n");
  console.log(`  X_API_KEY=${consumerKey}`);
  console.log(`  X_API_KEY_SECRET=${consumerSecret}`);
  console.log(`  X_ACCESS_TOKEN=${accessToken}`);
  console.log(`  X_ACCESS_TOKEN_SECRET=${accessSecret}\n`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
