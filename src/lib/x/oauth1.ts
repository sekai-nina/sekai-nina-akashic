/**
 * X (Twitter) の OAuth 1.0a 署名 (HMAC-SHA1)。投稿 (#463) と、世界新奈のアカウントで
 * アプリを許可してトークンを取る CLI (`pnpm cli:x-authorize`) が使う。
 *
 * 検索 (`src/lib/twitter/x-search.ts`) はアプリ単位の Bearer Token で足りるが、投稿は
 * 「どのアカウントとして書くか」が要るのでユーザー単位の署名にする。
 * 署名の作り方は https://developer.x.com/en/docs/authentication/oauth-1-0a/creating-a-signature
 */
import { createHmac, randomBytes } from "node:crypto";

export interface OAuth1Credentials {
  consumerKey: string;
  consumerSecret: string;
  /** アカウントのアクセストークン。request_token を取るときはまだ無い */
  token?: string;
  tokenSecret?: string;
}

/** RFC 3986 のパーセントエンコード (encodeURIComponent は !'()* を残すので足す) */
export function percentEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface SignInput {
  method: string;
  /** クエリを含まない URL */
  url: string;
  /** クエリ・フォームの値 (JSON 本文は署名に入れない) */
  params?: Record<string, string>;
  /** oauth_callback / oauth_verifier など、ヘッダーに載せる追加の oauth_* */
  extraOAuth?: Record<string, string>;
  /** テスト用 */
  nonce?: string;
  timestamp?: string;
}

/** 署名済みの `Authorization: OAuth ...` ヘッダーの値を返す */
export function buildOAuth1Header(creds: OAuth1Credentials, input: SignInput): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: creds.consumerKey,
    oauth_nonce: input.nonce ?? randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: input.timestamp ?? String(Math.floor(Date.now() / 1000)),
    oauth_version: "1.0",
    ...(creds.token ? { oauth_token: creds.token } : {}),
    ...input.extraOAuth,
  };
  const all = { ...input.params, ...oauth };
  const paramString = Object.keys(all)
    .map((k) => [percentEncode(k), percentEncode(all[k])] as const)
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const base = [input.method.toUpperCase(), percentEncode(input.url), percentEncode(paramString)].join("&");
  const key = `${percentEncode(creds.consumerSecret)}&${percentEncode(creds.tokenSecret ?? "")}`;
  const signature = createHmac("sha1", key).update(base).digest("base64");
  const header: Record<string, string> = { ...oauth, oauth_signature: signature };
  return (
    "OAuth " +
    Object.keys(header)
      .sort()
      .map((k) => `${percentEncode(k)}="${percentEncode(header[k])}"`)
      .join(", ")
  );
}
