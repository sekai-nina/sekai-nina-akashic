import * as z from "zod";
import { prisma } from "@/lib/db";
import { articleSiteUrl, composeTweetText, TWEET_INTERVAL_LABEL, TWEET_MAX_WEIGHT, tweetWeight, validateTweetText } from "@/lib/article-tweets/compose";
import { ArticleTweetStateError, cancelArticleTweet, listArticleTweets, requeueArticleTweet, updateArticleTweetText } from "@/lib/domain/article-tweets";
import { ARTICLE_TWEET_STATUS_LABELS, toJstDateTimeLocal } from "@/lib/utils";
import { SHORT_ID, titleOf } from "./article";
import { assertNoCopy } from "./copy";
import { assertSeen, CardStale, defineOp, OpError, type CardDraft, type CardResult, type OpContext } from "./define";

/**
 * 新しい記事の告知ツイート (docs/fitan-pane-design.md の 15)。X に出るものなので、変えるのはすべて確認カード。
 * 記事 1 本に告知は 1 つなので、記事の shortId で指す。順番待ちに入れるのは公開の push だけで、ここからは新しく作れない
 */
const ADMIN = ["admin"] as const;
const HREF = "/articles/tweets";
const DONE_SHOWN = 5;

export const listTweetsOp = defineOp({
  name: "tweet.list",
  tool: "list_article_tweets",
  label: "告知ツイートを見る",
  risk: "read",
  roles: ADMIN,
  notWhileWriting: true,
  step: "告知ツイートを見ています",
  description: "新しい記事の告知ツイートの、順番待ち・失敗 (waiting。上から順に出る) と、出したもの・取り消したもの (done。新しい 5 件だけ) を返す。",
  input: z.object({}),
  async run({ seen }) {
    const { waiting, done, nextPostAt } = await listArticleTweets();
    const item = (t: (typeof waiting)[number]) => {
      seen.articles.set(t.article.shortId, { title: t.article.title });
      return { shortId: t.article.shortId, title: t.article.title, status: ARTICLE_TWEET_STATUS_LABELS[t.status], text: t.effectiveText, ...(t.lastError ? { error: t.lastError.slice(0, 200) } : {}) };
    };
    return { waiting: waiting.map(item), nextPostAt: waiting.length ? (nextPostAt && nextPostAt > new Date() ? `${toJstDateTimeLocal(nextPostAt)} (日本時間)` : "すぐ") : null, interval: TWEET_INTERVAL_LABEL, done: done.slice(0, DONE_SHOWN).map(item) };
  },
});

/** X がリンク・宛先にするもの。URL は ASCII だけ (「https://…です」の「です」は URL ではない)。https:// の無いドメインと全角の ＠ も数える */
const LINKS = /https?:\/\/[\x21-\x7e]+|[@＠][A-Za-z0-9_]{1,15}|(?<![\w.@＠/-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[\x21-\x7e]*)?/gi;
const linksIn = (s: string) => [...new Set((s.match(LINKS) ?? []).map((l) => l.replace(/^＠/, "@").replace(/[.,)]+$/, "")))];

/** AI が書いた文に、頼まれていないリンク・宛先を入れさせない。記事の URL は必ず残す */
function checkText(ctx: OpContext, text: string, current: string, url: string) {
  const invalid = validateTweetText(text);
  if (invalid) throw new OpError(invalid);
  if (!linksIn(text).includes(url)) throw new OpError(`告知には記事の URL を必ず入れてください: ${url}`);
  if (ctx.confirmed) return;
  const known = new Set([...linksIn(current), ...linksIn(ctx.said), url]);
  const added = linksIn(text).filter((l) => !known.has(l));
  if (added.length) throw new OpError(`頼まれていないリンク・宛先が入っています: ${added.slice(0, 3).join(" ")}。外してください`);
}

export const changeTweetOp = defineOp({
  name: "tweet.change",
  tool: "prepare_tweet_change",
  label: "告知ツイートを変える",
  risk: "confirm",
  roles: ADMIN,
  intents: ["edit", "remove", "hide", "cancel"],
  about: "tweet",
  notWhileWriting: true,
  step: "告知ツイートを確かめています",
  description:
    "まだ出していない告知ツイートを変える確認カードを出す。先に list_article_tweets で今の文を読む。" +
    "action は edit (文を直す。text に全文を書く。記事の URL は残す)・reset (決まった形の文に戻す)・cancel (取り消す)・requeue (失敗か取り消しを順番待ちに戻す)。" +
    "X に出したあとのツイートは変えられない。",
  input: z
    .object({ shortId: SHORT_ID, action: z.enum(["edit", "reset", "cancel", "requeue"]), text: z.string().trim().max(600).optional() })
    .refine((i) => i.action !== "edit" || !!i.text, "edit には text が要ります"),
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "articles", [i.shortId]);
    const t = await prisma.articleTweet.findFirst({
      where: { article: { shortId: i.shortId } },
      select: { id: true, status: true, text: true, lastError: true, article: { select: { shortId: true, title: true, path: true, type: true, draft: true, unlisted: true } } },
    });
    if (!t || t.status === "skipped") throw new OpError("この記事には、告知ツイートがありません。はじめて公開したときに順番待ちに入ります");
    const waiting = t.status === "queued" || t.status === "failed";
    if (i.action === "requeue" ? t.status !== "failed" && t.status !== "canceled" : !waiting) {
      throw new OpError(`いまは「${ARTICLE_TWEET_STATUS_LABELS[t.status]}」なので、できません${t.status === "posted" ? "。X に出したツイートは、X で直すか消してください" : ""}`);
    }
    if (i.action === "requeue" && (t.article.draft || t.article.unlisted)) throw new OpError("記事が非公開なので、告知は出せません");
    const typical = composeTweetText(t.article);
    const now = t.text ?? typical;
    const next = i.action === "edit" ? i.text! : i.action === "reset" ? typical : now;
    if (i.action === "edit" || i.action === "reset") {
      if (next === now) throw new OpError("今の文と同じです");
      if (i.action === "edit") {
        checkText(ctx, next, now, articleSiteUrl(i.shortId));
        await assertNoCopy(ctx, "告知", next);
      }
    }
    const rows = [
      { label: "記事", lines: [titleOf(t.article)], strong: true },
      { label: "状態", lines: [`${ARTICLE_TWEET_STATUS_LABELS[t.status]}${i.action === "cancel" ? ` → ${ARTICLE_TWEET_STATUS_LABELS.canceled}` : i.action === "requeue" ? ` → ${ARTICLE_TWEET_STATUS_LABELS.queued}` : ""}`] },
      ...(t.lastError ? [{ label: "失敗の理由", lines: [t.lastError.slice(0, 200)], warn: true }] : []),
      ...(next === now
        ? [{ label: "告知の文", lines: now.split("\n") }]
        : [
            { label: "今の文", lines: now.split("\n") },
            { label: "直したあと", lines: next.split("\n"), strong: true },
            { label: "長さ", lines: [`${tweetWeight(next)} / ${TWEET_MAX_WEIGHT}（日本語は 1 文字を 2 と数えます）`] },
          ]),
    ];
    const queue = `順番が来たら、この文が X に出ます（前の告知から ${TWEET_INTERVAL_LABEL} 空けます）。出たあとは、ここでは直せません。`;
    const textOnly = t.status === "failed" ? "文だけを直します。もう一度出すには、続けて「告知を順番待ちに戻して」と頼んでください。" : queue;
    return {
      ...{
        edit: { title: "告知ツイートの文を直しますか？", button: "この文に直す", note: textOnly },
        reset: { title: "告知ツイートを、決まった形の文に戻しますか？", button: "決まった形に戻す", note: textOnly },
        cancel: { title: "この告知ツイートを取り消しますか？", button: "告知を取り消す", note: "X には出なくなります。あとで「順番待ちに戻して」と頼めば戻せます。" },
        requeue: { title: "この告知を順番待ちに戻しますか？", button: "順番待ちに戻す", note: t.status === "failed" ? `X にもう出ていないか、先に確かめてください。${queue}` : queue },
      }[i.action],
      rows,
      href: HREF,
      state: { id: t.id, status: t.status, text: t.text, next: i.action === "edit" ? next : null },
    };
  },
  async execute(_ctx, i, draft): Promise<CardResult> {
    const { id, next } = draft.state as { id: string; next: string | null };
    try {
      if (i.action === "cancel") await cancelArticleTweet(id);
      else if (i.action === "requeue") await requeueArticleTweet(id);
      else await updateArticleTweetText(id, next);
    } catch (e) {
      // カードを作り直したあとで、cron が投稿を始めた
      if (e instanceof ArticleTweetStateError) throw new CardStale();
      throw e;
    }
    return {
      title: { edit: "告知の文を直しました", reset: "決まった形の文に戻しました", cancel: "告知を取り消しました", requeue: "順番待ちに戻しました" }[i.action],
      rows: draft.rows.filter((r) => ["記事", "直したあと"].includes(r.label)),
      links: [{ label: "告知を見る", href: HREF }],
      href: HREF,
    };
  },
});
