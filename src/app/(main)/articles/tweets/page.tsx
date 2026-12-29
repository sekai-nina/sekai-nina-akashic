import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { TWEET_INTERVAL_LABEL } from "@/lib/article-tweets/compose";
import { listArticleTweets } from "@/lib/domain/article-tweets";
import { ARTICLE_TWEET_STATUS_BADGE, ARTICLE_TWEET_STATUS_LABELS, ARTICLE_TYPE_LABELS, formatDate } from "@/lib/utils";
import { tweetUrl } from "@/lib/x/post";
import { TweetRowActions } from "./tweet-row";
import { PageBackLink } from "@/components/page-back-link";

/**
 * 新しい記事の告知ツイート (#463)。**admin のみ。**
 * 初めて公開状態で push された記事がここに並び、15 分ごとの cron が古い順に、前の投稿から 3 時間空けて
 * 世界新奈の X アカウントで 1 件ずつ出す。投稿前なら文面を直す・取り消すことができる。
 */
export default async function ArticleTweetsPage() {
  const session = await auth();
  if (!session?.user || session.user.role !== "admin") redirect("/articles");

  const { waiting, done, nextPostAt, configured } = await listArticleTweets();

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6">
        <PageBackLink href="/articles" className="text-sm text-slate-500 hover:underline">
          ← 記事一覧
        </PageBackLink>
        <h1 className="text-2xl font-bold text-slate-900 mt-2">告知ツイート</h1>
        <p className="text-slate-500 text-sm mt-1">
          初めて公開した記事を、世界新奈の X アカウントで古い順に 1 件ずつ告知します。前の投稿から {TWEET_INTERVAL_LABEL}空け、
          サイトに記事ページが出てから投稿します。投稿の前なら文面を直したり取り消したりできます
        </p>
        {nextPostAt && nextPostAt.getTime() > Date.now() && (
          <p className="text-sm text-slate-600 mt-2">次に投稿できるのは {formatDate(nextPostAt.toISOString(), true)} 以降です</p>
        )}
      </div>

      {!configured && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg px-4 py-3 mb-6">
          X のトークン (<span className="font-mono">X_API_KEY</span> / <span className="font-mono">X_API_KEY_SECRET</span> /{" "}
          <span className="font-mono">X_ACCESS_TOKEN</span> / <span className="font-mono">X_ACCESS_TOKEN_SECRET</span>)
          が設定されていないため、投稿しません。並ぶだけです
        </div>
      )}

      <Section title="投稿待ち・止まった" count={waiting.length} empty="投稿待ちの告知はありません">
        {waiting.map((i) => (
          <Item key={i.id} item={i} />
        ))}
      </Section>
      <Section title="投稿済み・取り消し (新しい順)" count={done.length} empty="まだありません">
        {done.map((i) => (
          <Item key={i.id} item={i} />
        ))}
      </Section>
    </div>
  );
}

type Item = Awaited<ReturnType<typeof listArticleTweets>>["waiting"][number];

function Section({ title, count, empty, children }: { title: string; count: number; empty: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="text-sm font-semibold text-slate-700 mb-2">
        {title} <span className="text-slate-400 font-normal">{count} 件</span>
      </h2>
      {count === 0 ? (
        <p className="text-sm text-slate-400">{empty}</p>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">{children}</div>
      )}
    </section>
  );
}

function Item({ item }: { item: Item }) {
  const status = item.status;
  return (
    <div className="px-4 py-3">
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className={`text-xs px-1.5 py-0.5 rounded ${ARTICLE_TWEET_STATUS_BADGE[status]}`}>{ARTICLE_TWEET_STATUS_LABELS[status]}</span>
        <Link href={`/articles/${item.article.shortId}`} className="font-medium text-slate-900 hover:underline">
          {item.article.title || item.article.shortId}
        </Link>
        {item.article.type && <span className="text-xs text-slate-400">{ARTICLE_TYPE_LABELS[item.article.type]}</span>}
        <span className="text-xs text-slate-400 ml-auto">
          {item.postedAt ? `投稿 ${formatDate(item.postedAt.toISOString(), true)}` : `登録 ${formatDate(item.createdAt.toISOString(), true)}`}
        </span>
      </div>
      <pre className="mt-2 whitespace-pre-wrap text-sm text-slate-700 bg-slate-50 rounded px-3 py-2 font-sans">{item.effectiveText}</pre>
      {item.lastError && status !== "posted" && <p className="mt-1 text-sm text-red-700">{item.lastError}</p>}
      {item.tweetId && (
        <a href={tweetUrl(item.tweetId)} target="_blank" rel="noreferrer" className="mt-1 inline-block text-sm text-blue-700 hover:underline">
          ツイートを開く
        </a>
      )}
      <TweetRowActions id={item.id} status={status} text={item.effectiveText} customized={item.text != null} />
    </div>
  );
}
