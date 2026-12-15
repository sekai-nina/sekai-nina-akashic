/**
 * 記事の告知ツイート (#463) の文面と、キューから次に出すものを決める純粋関数。
 * DB や X には触らない (`src/lib/domain/article-tweets.ts` が使う)。
 */
import type { ArticleType } from "@prisma/client";
import { ARTICLE_TYPE_LABELS } from "@/lib/utils";

export const SITE_ORIGIN = "https://sekai-nina.com";

/**
 * Cloudflare Pages の本番の別名。中身は sekai-nina.com と同じデプロイ。
 * sekai-nina.com のゾーンはボット対策で Vercel (AWS) からの取得を弾くことがあるので、公開の確認はこちらでも見る
 */
export const PAGES_ORIGIN = "https://sekai-nina-site.pages.dev";

/** サイトの記事ページ (`/articles/{short_id}`。sekai-nina-site の getArticleSlug) */
export function articleSiteUrl(shortId: string): string {
  return `${SITE_ORIGIN}/articles/${shortId}`;
}

/**
 * 公開の確認に見る URL。末尾の / まで付けた正規の URL (付けないと 308 で寄り道する)。
 * キャッシュを通らないよう、毎回違うクエリを付ける
 */
export function siteCheckUrls(shortId: string, nonce: string): string[] {
  return [SITE_ORIGIN, PAGES_ORIGIN].map((o) => `${o}/articles/${shortId}/?check=${nonce}`);
}

/** 前の投稿からこれだけ空ける */
export const TWEET_INTERVAL_MS = 3 * 60 * 60 * 1000;
/** これだけ失敗したら failed で止める */
export const MAX_TWEET_ATTEMPTS = 3;
/** キューに入ってからこれだけたってもサイトにページが出なければ failed にする */
export const SITE_WAIT_LIMIT_MS = 24 * 60 * 60 * 1000;

/** X の上限 (重み付きの文字数)。日本語は 1 文字 2、URL は長さに依らず 23 */
export const TWEET_MAX_WEIGHT = 280;
const URL_WEIGHT = 23;
// URL に使える ASCII だけ (「https://…です」の「です」を URL に含めて少なく数えないように)
const URL_RE = /https?:\/\/[\x21-\x7e]+/g;

/** twitter-text v3 で 1 と数える範囲 (ラテン文字・一部の記号)。それ以外は 2 */
function charWeight(cp: number): number {
  if (cp <= 0x10ff) return 1;
  if (cp >= 0x2000 && cp <= 0x200d) return 1;
  if (cp >= 0x2010 && cp <= 0x201f) return 1;
  if (cp >= 0x2032 && cp <= 0x2037) return 1;
  return 2;
}

/** X が数える文字数 (目安。絵文字の結合などの細部は数え方が違いうるので、上限には余裕を持たせる) */
export function tweetWeight(text: string): number {
  let weight = 0;
  const rest = text.normalize("NFC").replace(URL_RE, () => {
    weight += URL_WEIGHT;
    return "";
  });
  for (const ch of rest) weight += charWeight(ch.codePointAt(0)!);
  return weight;
}

export interface TweetArticle {
  shortId: string;
  title: string;
  type: ArticleType | null;
}

/**
 * 型どおりの文面。
 *
 * ```
 * 【言葉】記事を追加しました
 * 「タイトル」
 * https://sekai-nina.com/articles/xxxxxxx
 * ```
 *
 * type が無ければ【】を付けない。タイトルが無ければその行を省く。長すぎるタイトルは「…」で切る。
 */
export function composeTweetText(article: TweetArticle): string {
  const head = `${article.type ? `【${ARTICLE_TYPE_LABELS[article.type]}】` : ""}記事を追加しました`;
  const url = articleSiteUrl(article.shortId);
  const title = article.title.trim();
  if (!title) return `${head}\n${url}`;
  const build = (t: string) => `${head}\n「${t}」\n${url}`;
  if (tweetWeight(build(title)) <= TWEET_MAX_WEIGHT) return build(title);
  const chars = [...title];
  while (chars.length && tweetWeight(build(`${chars.join("")}…`)) > TWEET_MAX_WEIGHT) chars.pop();
  return build(`${chars.join("")}…`);
}

/** 人が直した文面の確認。問題があれば画面に出す文を返す */
export function validateTweetText(text: string): string | null {
  if (!text.trim()) return "文面が空です";
  const w = tweetWeight(text);
  if (w > TWEET_MAX_WEIGHT) return `長すぎます (${w} / ${TWEET_MAX_WEIGHT}。日本語は 1 文字 2、URL は 23 と数えます)`;
  return null;
}

/**
 * 次に投稿してよい時刻。前の投稿が無ければ今すぐ。
 * 夜間も止めない (#463 の合意)
 */
export function nextPostAllowedAt(lastPostedAt: Date | null): Date | null {
  return lastPostedAt ? new Date(lastPostedAt.getTime() + TWEET_INTERVAL_MS) : null;
}

/** 画面・ログ用の「3 時間」 */
export const TWEET_INTERVAL_LABEL = `${TWEET_INTERVAL_MS / 3_600_000} 時間`;

export function canPostNow(lastPostedAt: Date | null, now: Date): boolean {
  const at = nextPostAllowedAt(lastPostedAt);
  return !at || now.getTime() >= at.getTime();
}
