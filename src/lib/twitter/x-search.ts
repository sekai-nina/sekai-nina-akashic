/**
 * X (Twitter) API v2 search — curepo (Python) からの TS 移植。
 *
 * 2 本のエンドポイントを使い分ける:
 * - recent search (`/2/tweets/search/recent`): 直近 7 日だけ。X 言及監視 (毎日の差分) が使う
 * - full-archive search (`/2/tweets/search/all`): 2006 年 3 月以降の全期間。レポ収集が使う
 *
 * どちらも X API の従量課金 (pay-per-usage) で、取得したポスト 1 件ごとに課金される
 * (同じポストを同じ日に何度取っても 1 件。エンドポイントの違いでは単価は変わらない)。
 * full-archive は 1 ページ 500 件まで・1 秒 1 リクエスト (15 分 300 回) の制限がある。
 *
 * 元実装: sekai-nina-project/curepo/app.py の x_search_recent / build_query 等。
 * twscrape（全期間スクレイピング）は移植しない（Python 専用・ToS リスクのため curepo に残置）。
 */

const BASE_URL = "https://api.x.com/2";

export interface HashtagGroup {
  tags: string[];
  op: "and" | "or"; // グループ内の結合
}

export interface XMediaItem {
  mediaKey: string;
  type: string; // photo | video | animated_gif
  imageUrl: string;
  width: number | null;
  height: number | null;
  altText: string;
}

export interface XTweet {
  tweetId: string;
  authorUsername: string;
  authorName: string;
  text: string;
  createdAt: string; // ISO8601（X API の created_at）
  likeCount: number;
  retweetCount: number;
  replyCount: number;
  quoteCount: number;
  url: string;
  media: XMediaItem[];
}

/** HTTP ステータスを保持したエラー。ドメイン層/アクションでユーザー向けに整形する。 */
export class XApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "XApiError";
    this.status = status;
  }
}

// recent search の 1 回の収集で辿るページ数の上限（100件/ページ）。暴走防止。
export const DEFAULT_MAX_PAGES = 10;

/** full-archive search が遡れる最古の時刻。start_time を省くと API は「30 日前」にするので明示する */
export const ARCHIVE_START = "2006-03-21T00:00:00Z";

/**
 * full-archive search の 1 回の収集で叩くリクエスト数の上限。
 * 期間が長く該当が疎だと、数件や 0 件のページが next_token 付きで続くことがあるため、件数とは別に止める。
 */
export const ARCHIVE_MAX_REQUESTS = 10;

// --- query helpers ---

function normalizeHashtags(raw: string[]): string[] {
  const tags: string[] = [];
  for (const t of raw) {
    const trimmed = t.trim().replace(/^#+/, "").trim();
    if (trimmed) tags.push("#" + trimmed);
  }
  return tags;
}

/** 1 グループ内のタグを AND(=スペース) / OR で結合。複数なら括弧で包む。 */
function buildGroup(tags: string[], op: "and" | "or"): string {
  const norm = normalizeHashtags(tags);
  if (norm.length === 0) return "";
  const joiner = op === "or" ? " OR " : " ";
  const s = norm.join(joiner);
  return norm.length > 1 ? `(${s})` : s;
}

/**
 * グループの配列を groupOp (AND/OR) で結合。例: ((#A #B) OR #C)
 *
 * X は 2026-12-04 から OR を AND より先に結びつける (前は逆)。どちらでも同じ意味になるよう、
 * 複数のものを結合したら必ず括弧で包む。`extra` に OR を書くときも、呼び出し側が括弧で包む。
 */
export function buildQuery(
  groups: HashtagGroup[],
  groupOp: "and" | "or",
  excludeRetweets: boolean,
  langJa: boolean,
  extra = ""
): string {
  const groupStrs = groups
    .map((g) => buildGroup(g.tags, g.op))
    .filter((s) => s.length > 0);

  if (groupStrs.length === 0 && !extra.trim()) {
    throw new XApiError(400, "ハッシュタグまたは追加クエリを1つ以上指定してください");
  }

  const parts: string[] = [];
  if (groupStrs.length > 0) {
    const combiner = groupOp === "or" ? " OR " : " ";
    const core = groupStrs.join(combiner);
    parts.push(groupStrs.length > 1 ? `(${core})` : core);
  }
  if (extra.trim()) parts.push(extra.trim());

  let query = parts.join(" ");
  if (langJa) query += " lang:ja";
  if (excludeRetweets) query += " -is:retweet";
  return query;
}

// --- time helpers ---

/** "YYYY-MM-DD" (JST) を UTC の RFC3339 に変換。 */
export function jstDateToUtcRfc3339(dateStr: string, endOfDay: boolean): string {
  const time = endOfDay ? "23:59:59" : "00:00:00";
  // JST は UTC+9。明示オフセット付き ISO を Date に渡すと UTC に正規化される。
  const d = new Date(`${dateStr}T${time}+09:00`);
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

const toRfc3339 = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * full-archive search に渡す窓。start が無ければ ARCHIVE_START (省くと API が 30 日前に絞る)、
 * end は無ければ・未来なら現在の少し前 (未来・直前の end_time は 400)。start >= end なら呼び出し側で止める。
 */
export function clampArchiveWindow(
  startRfc: string | null,
  endRfc: string | null,
  now = Date.now()
): { start: string; end: string } {
  const floor = new Date(ARCHIVE_START).getTime();
  const ceil = now - 15 * 1000;
  let s = startRfc ? new Date(startRfc).getTime() : floor;
  if (s < floor) s = floor;
  let e = endRfc ? new Date(endRfc).getTime() : ceil;
  if (e > ceil) e = ceil;
  return { start: toRfc3339(s), end: toRfc3339(e) };
}

/** recent search は直近7日間のみ。範囲を API が許す窓にクランプする。 */
export function clampRecentWindow(
  startRfc: string | null,
  endRfc: string | null
): { start: string | null; end: string | null } {
  const now = Date.now();
  const floor = now - 7 * 24 * 60 * 60 * 1000 + 2 * 60 * 1000; // 余裕を持たせる
  const ceil = now - 15 * 1000; // end_time は現在より十分前である必要

  let s = startRfc ? new Date(startRfc).getTime() : null;
  let e = endRfc ? new Date(endRfc).getTime() : null;
  if (s !== null && s < floor) s = floor;
  if (e !== null && e > ceil) e = ceil;

  const fmt = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { start: s !== null ? fmt(s) : null, end: e !== null ? fmt(e) : null };
}

// --- X API ---

interface XUser {
  id: string;
  username?: string;
  name?: string;
}
interface XMedia {
  media_key: string;
  type?: string;
  url?: string;
  preview_image_url?: string;
  width?: number;
  height?: number;
  alt_text?: string;
}

export interface XSearchOptions {
  /** この ID より新しいツイートだけ返す。start_time とは同時に渡せない (どちらか一方) */
  sinceId?: string;
  bearerToken?: string;
}

export interface XSearchResult {
  tweets: XTweet[];
  /** 上限 (ページ数・件数) で打ち切り、まだ古い側に続きがある */
  truncated: boolean;
}

type SearchEndpoint = "recent" | "all";

const ENDPOINTS: Record<SearchEndpoint, { path: string; pageSize: number; minIntervalMs: number }> = {
  recent: { path: "/tweets/search/recent", pageSize: 100, minIntervalMs: 0 },
  // full-archive は 1 秒 1 リクエスト。余裕を見て 1.1 秒あける
  all: { path: "/tweets/search/all", pageSize: 500, minIntervalMs: 1100 },
};

const lastRequestAt: Record<SearchEndpoint, number> = { recent: 0, all: 0 };

/** 前のリクエストから決まった間をあける。期間を分けて続けて呼ぶので、呼び出しをまたいで覚える */
async function waitTurn(endpoint: SearchEndpoint) {
  const { minIntervalMs } = ENDPOINTS[endpoint];
  const wait = Math.min(minIntervalMs, lastRequestAt[endpoint] + minIntervalMs - Date.now());
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt[endpoint] = Date.now();
}

/**
 * recent search を maxPages 分ページングして取得。
 * 写真は url、動画/GIF は preview_image_url（サムネ）を画像として扱う。
 */
export async function xSearchRecent(
  query: string,
  startTime: string | null,
  endTime: string | null,
  maxPages: number,
  opts: XSearchOptions = {}
): Promise<XTweet[]> {
  const r = await xSearch("recent", query, startTime, endTime, maxPages * ENDPOINTS.recent.pageSize, maxPages, opts);
  return r.tweets;
}

/**
 * full-archive search で新しい順に最大 maxTweets 件取る。startTime は必須
 * (省くと API が 30 日前に絞るので、全期間なら ARCHIVE_START を渡す。clampArchiveWindow が埋める)。
 */
export async function xSearchArchive(
  query: string,
  startTime: string,
  endTime: string | null,
  maxTweets: number,
  opts: Omit<XSearchOptions, "sinceId"> = {}
): Promise<XSearchResult> {
  return xSearch("all", query, startTime, endTime, maxTweets, ARCHIVE_MAX_REQUESTS, opts);
}

/**
 * full-archive で、条件に当たるポストの数だけを数える (ポストは取らない。1 リクエスト約 $0.01)。
 * 31 日を超える期間は続きのページがあるので、その分リクエストが増える
 */
export async function xCountArchive(
  query: string,
  startTime: string,
  endTime: string,
  opts: Pick<XSearchOptions, "bearerToken"> = {}
): Promise<number> {
  const bearerToken = opts.bearerToken ?? process.env.X_BEARER_TOKEN ?? "";
  if (!bearerToken) throw new XApiError(500, "X_BEARER_TOKEN が未設定です (.env を確認)");
  let total = 0;
  let nextToken: string | undefined;
  for (let i = 0; i < ARCHIVE_MAX_REQUESTS; i++) {
    await waitTurn("all");
    const params = new URLSearchParams({ query, start_time: startTime, end_time: endTime, granularity: "day" });
    if (nextToken) params.set("next_token", nextToken);
    const resp = await fetch(`${BASE_URL}/tweets/counts/all?${params}`, { headers: { Authorization: `Bearer ${bearerToken}` } });
    if (!resp.ok) {
      throw new XApiError(resp.status, `X で件数を数えられませんでした (${resp.status}): ${(await resp.text()).slice(0, 300)}`);
    }
    const data = await resp.json();
    total += data.meta?.total_tweet_count ?? 0;
    nextToken = data.meta?.next_token;
    if (!nextToken) return total;
  }
  throw new XApiError(400, "期間が長すぎて、件数を数えきれませんでした");
}

async function xSearch(
  endpoint: SearchEndpoint,
  query: string,
  startTime: string | null,
  endTime: string | null,
  maxTweets: number,
  maxRequests: number,
  opts: XSearchOptions
): Promise<XSearchResult> {
  const { path, pageSize } = ENDPOINTS[endpoint];
  const bearerToken = opts.bearerToken ?? process.env.X_BEARER_TOKEN ?? "";
  if (!bearerToken) {
    throw new XApiError(500, "X_BEARER_TOKEN が未設定です (.env を確認)");
  }

  const headers = { Authorization: `Bearer ${bearerToken}` };
  const baseParams: Record<string, string> = {
    query,
    // note_tweet: 280 文字超のロングポストの全文 (無いと text が切れて返る)
    "tweet.fields": "created_at,public_metrics,author_id,lang,attachments,note_tweet",
    expansions: "author_id,attachments.media_keys",
    "user.fields": "username,name",
    "media.fields": "url,preview_image_url,type,width,height,alt_text",
  };
  if (startTime) baseParams.start_time = startTime;
  if (endTime) baseParams.end_time = endTime;
  if (opts.sinceId) baseParams.since_id = opts.sinceId;

  const tweets: XTweet[] = [];
  let nextToken: string | undefined;
  let requests = 0;
  let truncated = false;

  while (true) {
    const remaining = maxTweets - tweets.length;
    if (remaining <= 0 || requests >= maxRequests) {
      truncated ||= nextToken !== undefined;
      break;
    }
    const params = new URLSearchParams(baseParams);
    // max_results は 10 以上。残りが少なくても 10 件取り、超えた分は捨てる
    params.set("max_results", String(Math.min(pageSize, Math.max(10, remaining))));
    if (nextToken) params.set("next_token", nextToken);

    await waitTurn(endpoint);
    requests += 1;
    const resp = await fetch(`${BASE_URL}${path}?${params.toString()}`, {
      headers,
    });

    if (resp.status === 429) {
      const reset = Number(resp.headers.get("x-rate-limit-reset")) || Math.floor(Date.now() / 1000) + 60;
      const wait = Math.max(reset - Math.floor(Date.now() / 1000), 1);
      // 長時間待ちは避け、ここまでの取得分を返す
      if (wait > 90) {
        truncated = true;
        break;
      }
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (resp.status === 400) {
      throw new XApiError(400, `X API がクエリを拒否しました: ${(await resp.text()).slice(0, 300)}`);
    }
    if (resp.status === 401 || resp.status === 403) {
      throw new XApiError(
        resp.status,
        endpoint === "all"
          ? "X API 認証/権限エラー。Bearer Token と、アプリが全期間検索 (search/all) を使えるプランかを確認してください。"
          : "X API 認証/権限エラー。Bearer Token と API プラン (search は Basic 以上) を確認してください。"
      );
    }
    if (!resp.ok) {
      throw new XApiError(resp.status, `X API エラー ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    }

    const data = await resp.json();
    const includes = data.includes ?? {};
    const users = new Map<string, XUser>(
      (includes.users ?? []).map((u: XUser) => [u.id, u])
    );
    const mediaMap = new Map<string, XMedia>(
      (includes.media ?? []).map((m: XMedia) => [m.media_key, m])
    );

    for (const t of data.data ?? []) {
      if (tweets.length >= maxTweets) {
        truncated = true; // max_results の下限 10 で余分に取った分を捨てた
        break;
      }
      const m = t.public_metrics ?? {};
      const author: XUser = users.get(t.author_id) ?? { id: t.author_id };
      const uname = author.username ?? "";
      const mediaItems: XMediaItem[] = [];
      for (const key of t.attachments?.media_keys ?? []) {
        const md = mediaMap.get(key);
        if (!md) continue;
        const img = md.url || md.preview_image_url;
        if (!img) continue;
        mediaItems.push({
          mediaKey: key,
          type: md.type ?? "",
          imageUrl: img,
          width: md.width ?? null,
          height: md.height ?? null,
          altText: md.alt_text ?? "",
        });
      }
      tweets.push({
        tweetId: t.id,
        authorUsername: uname,
        authorName: author.name ?? "",
        text: t.note_tweet?.text ?? t.text ?? "",
        createdAt: t.created_at ?? "",
        likeCount: m.like_count ?? 0,
        retweetCount: m.retweet_count ?? 0,
        replyCount: m.reply_count ?? 0,
        quoteCount: m.quote_count ?? 0,
        url: uname
          ? `https://x.com/${uname}/status/${t.id}`
          : `https://x.com/i/status/${t.id}`,
        media: mediaItems,
      });
    }

    nextToken = data.meta?.next_token;
    if (!nextToken) break;
  }

  return { tweets, truncated };
}

/** 写真の高解像度を要求する URL を返す（curepo の name=large 付与）。 */
export function highResImageUrl(item: XMediaItem): string {
  let url = item.imageUrl;
  if (item.type === "photo" && !url.includes("name=")) {
    url += (url.includes("?") ? "&" : "?") + "name=large";
  }
  return url;
}
