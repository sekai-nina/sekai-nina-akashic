import { prisma } from "@/lib/db";
import { ARTICLE_REVIEW_LABELS } from "@/lib/utils";
import { GithubApiError } from "@/lib/github/client";
import {
  PushChangedError,
  pushArticlesPublishing,
  setArticleSiteVisibility,
  type ArticleActor,
  type ExpectedPush,
  type PushArticlesResult,
} from "./articles";
import { TalkStopError, type TalkAllowed, type TalkStop } from "./article-talk-stop";
import { ImageStopError, writeSources, type ImageAnswers, type ImageStop } from "./article-image-stop";
import { hitokotoFingerprint } from "@/lib/articles/hitokoto";
import { UntaggedSnapError, type UntaggedSnap } from "./article-tag-stop";
import { logAudit } from "./audit";

/**
 * 記事の push と公開・非公開の切り替え。**画面のボタンと、ふぃたんの確認カードの両方がここを通る**
 * (検査・記録・失敗の文言を 1 か所にする)。認可 (admin だけ) は呼び出し側で済ませておく。
 *
 * `expect` は確認カードで人が見た中身。違っていれば何も送らず PushChangedError を投げる (画面からは渡さない)。
 *
 * トークと同じ文がある記事が `allowed` の印なしで混ざっていたら、**1 本も送らずに** `stops` を返す。
 * 呼び出し側は同じ文を見せ、外して送るか、印を付けて一緒に送るかを選んでもらう。
 *
 * タグが空のスナップが新しくサイトに出るときも、1 本も送らずに `untagged` を返す (`allowed` では通らない)。
 * 画面と確認カードは先に選べなくしているので、ここに来るのは見せたあとでタグが消えたときなど。
 *
 * 本文に入れられない素材の画像や、まだ選んでいない端末の写真があれば、1 本も送らずに `imageStops` を返す。
 * `images` は画面で選んだもの。「引用」の引用元は、送る前に本文の説明へ書き足す。
 */
export type PushRunState = { ok: true; result: PushArticlesResult } | { ok: false; error: string; stops?: TalkStop[]; untagged?: UntaggedSnap[]; imageStops?: ImageStop[] };

/** 「引用」を選んだ写真の説明に引用元を書いてから `run` する。送らずに止まったら、開いている編集画面とぶつからないように元へ戻す */
async function withSources<T>(shortIds: string[], images: ImageAnswers, run: () => Promise<T>, sent: (r: T) => boolean): Promise<T> {
  const quoted = Object.entries(images).flatMap(([url, a]) => (a.kind === "quote" ? [url.replace(/^.*\/|\.webp$/g, "")] : []));
  if (!quoted.length) return run();
  const rows = await prisma.article.findMany({
    where: { shortId: { in: shortIds }, OR: quoted.map((name) => ({ body: { contains: name } })) },
    select: { id: true, title: true, body: true, hitokotoBodyHash: true, dirty: true, editedAt: true, updatedAt: true },
  });
  const written: { before: (typeof rows)[number]; body: string; at: Date }[] = [];
  for (const before of rows) {
    const body = writeSources(before.body, images);
    if (body === before.body) continue;
    // 引用元を足しただけなので、確認済みのひとことは確認済みのまま
    const confirmed = before.hitokotoBodyHash !== null && before.hitokotoBodyHash === hitokotoFingerprint(before.title, before.body);
    const [row] = await prisma.article.updateManyAndReturn({
      where: { id: before.id, updatedAt: before.updatedAt },
      data: { body, dirty: true, editedAt: new Date(), ...(confirmed ? { hitokotoBodyHash: hitokotoFingerprint(before.title, body) } : {}) },
      select: { updatedAt: true },
    });
    if (row) written.push({ before, body, at: row.updatedAt });
  }
  const undo = async () => {
    for (const { before, body, at } of written) {
      const { id, title: _, ...data } = before;
      const { count } = await prisma.article.updateMany({ where: { id, updatedAt: at }, data });
      // 公開の取り消しなどで行が動いていたら、足した引用元だけを戻す
      if (!count) await prisma.article.updateMany({ where: { id, body }, data: { body: before.body, hitokotoBodyHash: before.hitokotoBodyHash } });
    }
  };
  try {
    const r = await run();
    if (!sent(r)) await undo();
    return r;
  } catch (e) {
    await undo();
    throw e;
  }
}

/** 選んだ記事を 1 コミットで送る。`publishIds` の非公開の記事は公開にしてから一緒に送る */
export async function runPush(actor: ArticleActor, subject: string | null, ids: string[], publishIds: string[], expect?: ExpectedPush, allowed?: TalkAllowed, images: ImageAnswers = {}): Promise<PushRunState> {
  const all = [...new Set([...ids, ...publishIds])];
  // 「AI 書きたて (未確認)」は push させない (#327。画面でも選べない)
  const unreviewed = await prisma.article.count({ where: { shortId: { in: all }, needsReview: true } });
  if (unreviewed) {
    return {
      ok: false,
      error: `${ARTICLE_REVIEW_LABELS.needsReview}の記事が含まれています。編集画面で「${ARTICLE_REVIEW_LABELS.markReviewed}」を付けてください`,
    };
  }
  try {
    const result = await withSources(all, images, () => pushArticlesPublishing(subject, all, publishIds, actor, expect, allowed, images), (r) => !!r.commit);
    if (result.commit) {
      await logAudit({
        actorId: actor.id,
        action: "article.push",
        targetType: "github_commit",
        targetId: result.commit.commitSha,
        metadata: {
          url: result.commit.url,
          pushed: result.pushed,
          unchanged: result.unchanged,
          blocked: result.blocked,
          conflicts: result.conflicts,
          published: result.published ?? 0,
          dbError: result.dbError,
          talkAllowed: result.talkAllowed,
          ...(Object.keys(images).length ? { images } : {}),
        },
      });
    }
    return { ok: true, result };
  } catch (e) {
    if (e instanceof PushChangedError) throw e;
    if (e instanceof TalkStopError) return { ok: false, error: e.message, stops: e.stops };
    if (e instanceof UntaggedSnapError) return { ok: false, error: e.message, untagged: e.untagged };
    if (e instanceof ImageStopError) return { ok: false, error: e.message, imageStops: e.imageStops };
    if (e instanceof GithubApiError) {
      const hint =
        e.status === 422
          ? " — 読んだ時点からブランチが進んでいます。ページを再読み込みして、衝突が無ければもう一度 push してください"
          : e.status === 401 || e.status === 403
            ? " — ARTICLES_GITHUB_TOKEN が無効か、リポジトリへの書き込み権限がありません"
            : "";
      return { ok: false, error: `${e.message}${hint}` };
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 記事 1 本をサイトに公開する・サイトから隠す。その 1 本だけをすぐ送る */
export async function runSiteVisibility(actor: ArticleActor, shortId: string, hidden: boolean, expect?: ExpectedPush, allowed?: TalkAllowed, images: ImageAnswers = {}, updateOnly = false): Promise<PushRunState> {
  try {
    const r = await withSources([shortId], images, () => setArticleSiteVisibility(shortId, hidden, actor, expect, allowed, images, updateOnly), (r) => r.ok && !!r.push.commit);
    if (!r.ok) {
      return {
        ok: false,
        error:
          r.reason === "needs_review"
            ? `${ARTICLE_REVIEW_LABELS.needsReview}の記事は公開できません。編集画面で「${ARTICLE_REVIEW_LABELS.markReviewed}」を付けてから公開してください`
            : r.reason === "not_public"
              ? "この記事は今サイトに出ていないので、何もしませんでした。画面を読み直してください"
              : "記事が見つかりません",
      };
    }
    const p = r.push;
    if (p.conflicts) return { ok: false, error: "GitHub 側と衝突したため push できませんでした（設定は元に戻しました）。push 画面で確認してください" };
    if (p.blocked) return { ok: false, error: "公開以外の出典があるため push できませんでした（設定は元に戻しました）。push 画面で確認してください" };
    if (p.dbError) return { ok: false, error: `GitHub には載りましたが、DB の更新に失敗しました: ${p.dbError}` };
    return { ok: true, result: p };
  } catch (e) {
    if (e instanceof PushChangedError) throw e;
    if (e instanceof TalkStopError) return { ok: false, error: e.message, stops: e.stops };
    if (e instanceof UntaggedSnapError) return { ok: false, error: e.message, untagged: e.untagged };
    if (e instanceof ImageStopError) return { ok: false, error: e.message, imageStops: e.imageStops };
    if (e instanceof GithubApiError) return { ok: false, error: `push に失敗しました（設定は元に戻しました）: ${e.message}` };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
