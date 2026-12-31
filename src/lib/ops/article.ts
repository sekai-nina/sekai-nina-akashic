import * as z from "zod";
import { prisma, withSession } from "@/lib/db";
import { isColumnWithoutAuthor } from "@/lib/articles/author";
import { publishableHitokoto } from "@/lib/articles/hitokoto";
import { PUSH_CONFLICT_LABELS, type PushPlan } from "@/lib/articles/push";
import { planArticlesAs, previewArticlePush, PushChangedError, type ExpectedPush, type PushedArticleItem } from "@/lib/domain/articles";
import { runPush, runSiteVisibility, type PushRunState } from "@/lib/domain/article-push-run";
import { willTweet } from "@/lib/domain/article-tweets";
import { findTalkStops, TalkCheckFailedError, type TalkStop } from "@/lib/domain/article-talk-stop";
import { GithubApiError } from "@/lib/github/client";
import { ARTICLE_AUTHOR_LABELS, ARTICLE_REVIEW_LABELS, ARTICLE_TAG_STOP_LABELS, articleTagsHref, formatDate } from "@/lib/utils";
import { assertSeen, CardStale, defineOp, OpError, type CardDraft, type CardResult, type CardRow, type OpContext } from "./define";

/**
 * 記事の公開・push・取り下げ (docs/fitan-pane-design.md の ③)。
 *
 * AI の道具が作るのは確認カードまで。検査 (未確認・公開以外の出典・GitHub との衝突) も実行 (`runPush` /
 * `runSiteVisibility`) も push の画面と同じもの。押したときは、カードに出した中身 (blob SHA) のときだけ送る。
 */
const ADMIN = ["admin"] as const;
export const SHORT_ID = z.string().regex(/^[0-9A-Za-z_]{1,20}$/);
const PRESS_NOTE = "外に出ると「元に戻す」はできません。";

const SELECT = {
  shortId: true, title: true, path: true, body: true, draft: true, dirty: true, unlisted: true, needsReview: true, dossierId: true, updatedAt: true,
  type: true, frontmatterExtra: true, hitokoto: true, hitokotoBodyHash: true,
  tweet: { select: { status: true, lastError: true } },
} as const;

export async function loadArticles(ids: readonly string[]) {
  const rows = await prisma.article.findMany({ where: { shortId: { in: [...ids] } }, select: SELECT });
  const byId = new Map(rows.map((a) => [a.shortId, a]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw new OpError(`記事が見つかりません: ${missing.join(", ")}`);
  return ids.map((id) => byId.get(id)!);
}
type Row = Awaited<ReturnType<typeof loadArticles>>[number];
export const titleOf = (a: { title: string; path: string }) => a.title || a.path;

/** リンクの文に入れる題 */
const short = (title: string) => (title.length > 12 ? `${title.slice(0, 12)}…` : title);

/** 編集中の記事は、あとの保存とぶつかるので外から変えない */
export function assertNotEditing(ctx: OpContext, shortId: string) {
  if (ctx.editing.includes(shortId)) throw new OpError("この記事はいま編集中です。先に保存して編集画面を閉じてから、頼んでもらってください");
}

/** GitHub と突き合わせる。つながらないときは、直せる失敗として返す */
async function plan(draftAs: ReadonlyMap<string, boolean>) {
  try {
    return await planArticlesAs(draftAs);
  } catch (e) {
    if (e instanceof GithubApiError) throw new OpError(`GitHub を読めないので、いまは送れません: ${e.message}`);
    throw e;
  }
}

function problemOf(p: PushPlan, shortId: string): string | null {
  const conflict = p.conflicts.find((i) => i.article.shortId === shortId);
  if (conflict) return `GitHub と衝突しています（${PUSH_CONFLICT_LABELS[conflict.reason]}）`;
  return p.blocked.some((i) => i.article.shortId === shortId) ? "公開以外の出典があります" : null;
}

/** トークと同じ文がある記事。push のときに止めるものと同じ判定 */
async function talkStops(articles: readonly Row[]): Promise<TalkStop[] | null> {
  try {
    return await findTalkStops(articles.map((a) => ({ ...a, hitokoto: publishableHitokoto(a) })));
  } catch (e) {
    if (e instanceof TalkCheckFailedError) return null;
    throw e;
  }
}

const shaOf = (p: PushPlan): ExpectedPush => Object.fromEntries([...p.ok, ...p.unchanged].map((i) => [i.article.shortId, i.article.blobSha]));

/** 確かめたことの行。`stops` を渡さなければ、トークの写しもここで確かめて知らせる */
export async function checkedRows(ctx: OpContext, articles: readonly Row[], head = "確認済みの記事・", known?: TalkStop[]): Promise<CardRow[]> {
  const [sources, stops] = await Promise.all([
    withSession(ctx.user, (tx) => tx.articleSource.count({ where: { article: { shortId: { in: articles.map((a) => a.shortId) } }, status: { not: "pending" } } })),
    known ?? talkStops(articles),
  ]);
  const rows: CardRow[] = [{ label: "確かめたこと", lines: [`${head}出典 ${sources} 件${stops?.length === 0 ? "・トークの写しなし" : ""}`] }];
  if (!stops) rows.push({ label: "トークの写し", lines: ["確かめられませんでした"], warn: true });
  else if (stops.length && !known) {
    rows.push({ label: "トークの写し", lines: stops.flatMap((s) => [`トークの文とほぼ同じ所が ${s.copies.length} か所`, ...s.copies.slice(0, 3).map((c) => `「${c.length > 40 ? `${c.slice(0, 40)}…` : c}」`)]), warn: true });
  }
  return rows;
}

// ------------------------------------------------------------

export const listPushOp = defineOp({
  name: "article.listPush",
  tool: "list_articles_to_push",
  label: "送っていない記事を見る",
  risk: "read",
  roles: ADMIN,
  notWhileWriting: true,
  step: "まだ送っていない記事を確かめています",
  description:
    "まだサイトに送っていない (未 push の) 記事の一覧。push の画面と同じ分け方で返す。" +
    "「送っていない記事を全部 push して」のように、どの記事か言われていないときに使う。non_public は非公開の記事で、公開してよいと頼まれたものだけを publish に入れる。",
  input: z.object({}),
  async run({ seen }) {
    const [p, unreviewed] = await Promise.all([previewArticlePush(), prisma.article.findMany({ where: { dirty: true, needsReview: true }, select: { shortId: true } })]);
    if (p.state === "unconfigured") throw new OpError("GitHub につなぐ設定が無いので、push できません");
    if (p.state === "error") throw new OpError(`GitHub を読めませんでした: ${p.message}`);
    const wait = new Set(unreviewed.map((a) => a.shortId));
    const untagged = new Set(p.untagged);
    const item = (i: { article: { shortId: string; title: string; path: string } }) => {
      seen.articles.set(i.article.shortId, { title: titleOf(i.article) });
      return { shortId: i.article.shortId, title: titleOf(i.article), ...(wait.has(i.article.shortId) ? { cannot: ARTICLE_REVIEW_LABELS.needsReview } : untagged.has(i.article.shortId) ? { cannot: ARTICLE_TAG_STOP_LABELS.message } : {}) };
    };
    return {
      update: [...p.plan.ok, ...p.plan.unchanged].map(item),
      non_public: [...p.drafts.ok, ...p.drafts.unchanged].map(item),
      cannot_push: [p.plan, p.drafts].flatMap((x) => [...x.conflicts, ...x.blocked].map((i) => ({ ...item(i), cannot: problemOf(x, i.article.shortId) }))),
    };
  },
});

type Effect = "publish" | "republish" | "first" | "update" | "unchanged";
const EFFECT: Record<Effect, string> = {
  publish: "公開する。サイトに初めて出る",
  republish: "公開に戻す",
  first: "サイトに初めて出る",
  update: "更新を送る",
  unchanged: "サイトと同じ内容。未 push の印だけ外す",
};

interface PushState {
  publish: string[];
  update: string[];
  expect: ExpectedPush;
  tweet: string[];
  /** 「それでも出す」の印 (shortId → mark)。押す人が選んだ記事の分だけ使う */
  marks: Record<string, string>;
}

export const pushArticlesOp = defineOp({
  name: "article.push",
  tool: "prepare_push",
  label: "記事を公開・push する",
  risk: "confirm",
  roles: ADMIN,
  intents: ["publish"],
  notWhileWriting: true,
  step: "送る記事を確かめています",
  description:
    "記事をサイトに送る (push する) 確認カードを出す。送るのは、頼んだ人がカードのボタンを押したとき。" +
    "publish は非公開から公開にして送る記事、update は公開中で直した分を送る記事 (どちらも shortId)。" +
    "頼まれた記事だけを入れる。「これを公開して push して」なら publish に入れて 1 回だけ呼ぶ。複数の記事は 1 回にまとめる。",
  input: z
    .object({ publish: z.array(SHORT_ID).max(50).default([]), update: z.array(SHORT_ID).max(50).default([]) })
    .refine((i) => i.publish.length + i.update.length > 0, "記事を 1 本以上入れてください"),
  async prepare(ctx, i): Promise<CardDraft> {
    const ids = [...new Set([...i.publish, ...i.update])];
    assertSeen(ctx, "articles", ids);
    const articles = await loadArticles(ids);
    const publishing = new Set(i.publish.filter((id) => articles.find((a) => a.shortId === id)!.draft));
    const p = await plan(new Map(ids.map((id) => [id, false])));

    const skipped: string[] = [];
    const sending = articles.filter((a) => {
      const why = a.needsReview
        ? `${ARTICLE_REVIEW_LABELS.needsReview}の記事です。編集画面で「${ARTICLE_REVIEW_LABELS.markReviewed}」を付けてください`
        : a.draft && !publishing.has(a.shortId)
          ? "非公開の記事です。公開してよいか、はっきり頼んでください"
          : !a.draft && !a.dirty
            ? "もう送ってあります。新しい変更はありません"
            : a.draft && !a.dirty && ids.length > 1
              ? "前に隠した記事です。公開に戻すときは 1 本だけで頼んでください"
              : p.untagged.includes(a.shortId)
                ? ARTICLE_TAG_STOP_LABELS.message
                : problemOf(p, a.shortId);
      if (why) skipped.push(`${titleOf(a)}: ${why}`);
      return !why;
    });
    if (sending.length === 0) throw new OpError(`送れる記事がありません。${skipped.join(" ／ ")}`);

    const needTags = articles.filter((a) => p.untagged.includes(a.shortId) && !sending.includes(a));
    const isNew = new Set(p.ok.filter((x) => x.isNew).map((x) => x.article.shortId));
    const same = new Set(p.unchanged.map((x) => x.article.shortId));
    const effect = (a: Row): Effect =>
      a.draft ? (isNew.has(a.shortId) ? "publish" : "republish") : isNew.has(a.shortId) ? "first" : same.has(a.shortId) ? "unchanged" : "update";
    const tweet = sending.filter((a) => !same.has(a.shortId) && willTweet(a));
    const keep = new Set(sending.map((a) => a.shortId));
    // 内容が同じ記事は何も送らないので見ない (push のときの検査と同じ)
    const stops = await talkStops(sending.filter((a) => !same.has(a.shortId)));
    if (!stops) throw new OpError("トークと同じ文が無いかを確かめられなかったので、確認を出せません。もう一度頼んでもらってください");
    const state: PushState = {
      publish: sending.filter((a) => a.draft).map((a) => a.shortId),
      update: sending.filter((a) => !a.draft).map((a) => a.shortId),
      expect: Object.fromEntries(Object.entries(shaOf(p)).filter(([id]) => keep.has(id))),
      tweet: tweet.map((a) => a.shortId),
      marks: Object.fromEntries(stops.map((x) => [x.shortId, x.mark])),
    };

    const one = sending.length === 1 ? sending[0] : null;
    const rows: CardRow[] = one
      ? [
          { label: "記事", lines: [titleOf(one)], strong: true },
          { label: "今", lines: [one.draft ? "非公開 → 公開" : effect(one) === "first" ? "公開の設定だが、まだサイトに出ていない → サイトに出る" : effect(one) === "unchanged" ? EFFECT.unchanged : "公開中 → 直した分に更新"] },
          // 頼んだ覚えのない直しに気づけるように
          ...(effect(one) === "unchanged" ? [] : [{ label: "最後に直した", lines: [formatDate(one.updatedAt, true)] }]),
          { label: "送るもの", lines: ["この記事 1 本だけ"] },
        ]
      : (["publish", "republish", "first", "update", "unchanged"] as const).flatMap((k) => {
          const list = sending.filter((a) => effect(a) === k);
          return list.length ? [{ label: `${{ publish: "公開", republish: "公開に戻す", first: "はじめて出る", update: "更新", unchanged: "変わらない" }[k]} ${list.length} 本`, lines: list.map(titleOf), strong: k !== "unchanged" }] : [];
        });
    if (skipped.length) rows.push({ label: "送らないもの", lines: skipped, warn: true });
    rows.push({
      label: "一緒に起きること",
      lines:
        tweet.length === 0
          ? ["告知ツイートは出ません"]
          : one
            ? [`${isNew.has(one.shortId) ? "はじめての公開なので、" : ""}X の告知ツイートの順番待ちに入ります`]
            : [`${tweet.length} 本が X の告知ツイートの順番待ちに入ります`, ...tweet.map((a) => `・${titleOf(a)}`)],
    });
    rows.push(...(await checkedRows(ctx, sending, undefined, stops)));
    if (stops.length) rows.push({ label: "トークと同じ文", lines: [one ? "この記事にあります。直すか、それでも出すかを選んでください" : `${stops.length} 本にあります。選ばなければ、その記事を外して送ります`], warn: true });

    const noAuthor = sending.filter((a) => a.draft && isColumnWithoutAuthor(a));
    if (noAuthor.length) rows.push({ label: "著者", lines: one ? [ARTICLE_AUTHOR_LABELS.empty] : noAuthor.map((a) => `${titleOf(a)}: ${ARTICLE_AUTHOR_LABELS.empty}`), warn: true });

    const publishes = state.publish.length > 0;
    return {
      title: one ? (one.draft ? "この記事を公開しますか？" : "この記事を push しますか？") : `${sending.length} 本の記事を push しますか？`,
      button: one ? (one.draft ? "公開して push する" : "push する") : publishes ? `${sending.length} 本を公開・push する` : `${sending.length} 本を push する`,
      rows,
      note: PRESS_NOTE,
      href: one ? `/articles/${one.shortId}` : "/articles/push",
      state,
      ...(stops.length ? { stops: stops.map(({ shortId, title, copies }) => ({ shortId, title, copies })) } : {}),
      ...(needTags.length ? { links: needTags.slice(0, 3).map((a) => ({ label: `「${short(titleOf(a))}」に${ARTICLE_TAG_STOP_LABELS.add}`, href: articleTagsHref(a.shortId) })) } : {}),
      articles: sending.map((a) => a.shortId),
    };
  },
  async execute(ctx, _i, draft, allowed): Promise<CardResult> {
    const all = draft.state as PushState;
    // 「直す」のままの記事は外して送る
    const left = (draft.stops ?? []).filter((x) => !allowed.includes(x.shortId));
    const send = (ids: string[]) => ids.filter((id) => !left.some((x) => x.shortId === id));
    const pickSent = (r: Readonly<Record<string, string>>) => Object.fromEntries(send(Object.keys(r)).map((id) => [id, r[id]]));
    const s = { publish: send(all.publish), update: send(all.update), tweet: send(all.tweet), expect: pickSent(all.expect), marks: pickSent(all.marks) };
    const actor = { id: ctx.user.id };
    const single = s.publish.length === 1 && s.update.length === 0;
    const r = await sendOrStale(() => (single ? runSiteVisibility(actor, s.publish[0], false, s.expect, s.marks) : runPush(actor, null, s.update, s.publish, s.expect, s.marks)));
    const outcome: Record<PushedArticleItem["outcome"], string> = { published: "公開しました", new: single ? "公開しました" : "サイトに初めて出しました", updated: single ? "公開に戻しました" : "更新しました", unchanged: "同じ内容だったので、未 push の印だけ外しました" };
    const queued = await prisma.articleTweet.findMany({ where: { status: "queued", article: { shortId: { in: s.tweet } } }, select: { article: { select: { title: true, path: true } } } });
    const one = r.items.length === 1 ? r.items[0] : null;
    return {
      title: one ? (s.publish.length ? "公開しました" : one.outcome === "unchanged" ? "未 push の印を外しました" : "push しました") : `${r.items.length} 本を push しました`,
      rows: [
        ...(one ? [{ label: "記事", lines: [one.title] }] : r.items.map((i, n) => ({ label: n === 0 ? "記事" : "", lines: [`${i.title}（${outcome[i.outcome]}）`] }))),
        ...(left.length ? [{ label: "送らなかった記事", lines: [...left.map((x) => x.title), "トークと同じ文を直してから、もう一度頼んでください"], warn: true }] : []),
        ...(r.commit ? [{ label: "サイト", lines: ["数分で出ます"] }] : []),
        {
          label: "告知",
          lines: queued.length ? (one ? ["X の順番待ちに入りました"] : ["X の順番待ちに入りました", ...queued.map((t) => `・${titleOf(t.article)}`)]) : s.tweet.length ? ["順番待ちに入れられませんでした。告知の画面で確かめてください"] : ["出ません"],
          ...(s.tweet.length > queued.length ? { warn: true } : {}),
        },
        ...(r.dbError ? [{ label: "注意", lines: [`GitHub には載りましたが、Akashic の印を直せませんでした: ${r.dbError}`], warn: true }] : []),
      ],
      note: "外に出たので「元に戻す」はありません。隠すときも、確認が出ます。",
      links: [
        ...(queued.length ? [{ label: "告知を見る", href: "/articles/tweets" }] : []),
        ...left.slice(0, 3).map((x) => ({ label: `「${short(x.title)}」を直す`, href: `/articles/${x.shortId}/edit` })),
      ],
      ...(one && one.outcome !== "unchanged" ? { follow: { label: "サイトから隠す", op: "article.hide", input: { shortId: one.shortId } } } : {}),
      href: one ? `/articles/${one.shortId}` : "/articles",
    };
  },
});

export const hideArticleOp = defineOp({
  name: "article.hide",
  tool: "prepare_hide",
  label: "記事をサイトから隠す",
  risk: "confirm",
  roles: ADMIN,
  intents: ["hide"],
  notWhileWriting: true,
  step: "隠す記事を確かめています",
  description: "公開中の記事をサイトから隠す (取り下げる・非公開にする) 確認カードを出す。隠すのは、頼んだ人がカードのボタンを押したとき。1 回に 1 本。",
  input: z.object({ shortId: SHORT_ID }),
  async prepare(ctx, i): Promise<CardDraft> {
    assertSeen(ctx, "articles", [i.shortId]);
    const [a] = await loadArticles([i.shortId]);
    if (a.draft) throw new OpError(`「${titleOf(a)}」はもう非公開です`);
    const p = await plan(new Map([[a.shortId, true]]));
    const problem = problemOf(p, a.shortId);
    if (problem) throw new OpError(`「${titleOf(a)}」は隠せません。${problem}`);
    return {
      title: "この記事をサイトから隠しますか？",
      button: "サイトから隠す",
      rows: [
        { label: "記事", lines: [titleOf(a)], strong: true },
        { label: "今", lines: ["公開 → 非公開"] },
        { label: "送るもの", lines: [`この記事 1 本だけ${a.dirty ? "（まだ送っていない変更も一緒に送られます）" : ""}`] },
        {
          label: "一緒に起きること",
          lines: [a.tweet?.status === "queued" ? "順番待ちの告知ツイートは、出さずに取り消されます" : a.tweet?.status === "posted" ? "もう出した告知ツイートは、X に残ります" : "告知ツイートは出ません"],
        },
        { label: "残るもの", lines: ["サイトのページは消えますが、本文は公開リポジトリに残ります"] },
      ],
      note: "もう一度公開するときも、確認が出ます。",
      href: `/articles/${a.shortId}`,
      state: { shortId: a.shortId, expect: shaOf(p) },
    };
  },
  async execute(ctx, i, draft): Promise<CardResult> {
    const { expect } = draft.state as { expect: ExpectedPush };
    const r = await sendOrStale(() => runSiteVisibility({ id: ctx.user.id }, i.shortId, true, expect));
    return {
      title: "サイトから隠しました",
      rows: [
        { label: "記事", lines: r.items.map((x) => x.title) },
        { label: "サイト", lines: ["数分で消えます"] },
      ],
      href: `/articles/${i.shortId}`,
    };
  },
});

async function sendOrStale(run: () => Promise<PushRunState>) {
  try {
    const r = await run();
    // 印を付けたのに止まった = 見せたあとで、本文か同じ文が変わった
    if (!r.ok && r.stops) throw new CardStale();
    if (!r.ok) throw new OpError(r.error);
    return r.result;
  } catch (e) {
    if (e instanceof PushChangedError) throw new CardStale();
    throw e;
  }
}
