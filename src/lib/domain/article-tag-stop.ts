import { parseArticle, toArticleColumns } from "@/lib/articles/frontmatter";
import type { RenderedArticle } from "@/lib/articles/push";
import { mapWithConcurrency } from "@/lib/async";
import { getBlobText } from "@/lib/github/client";
import { ARTICLE_TAG_STOP_LABELS } from "@/lib/utils";

/**
 * タグが空のスナップ (`type: attribute`) を、新しくサイトに出させない (2026-12-29 オーナー確定)。
 *
 * 止める所は、どの入口からも必ず通る `pushDirtyArticles` の 1 か所。push の画面とふぃたんの確認カードは、同じ
 * `findUntaggedSnaps` で先に選べなくしておく。記事の画面と作業台の「公開する」は、開くたびに GitHub を読まないよう
 * DB だけで先に止める (公開中の記事を非公開に変えて未 push のときは、厳しめに止まる)。「それでも出す」は無い。
 *
 * **もうサイトに出ているスナップの更新は止めない** (タグの無い公開中の記事を直せるように)。出ているかは DB の
 * `draft` ではなく**公開リポジトリのファイル**で見る。`draft` は API や編集画面で先に外せるので、DB だけでは
 * 「公開中の更新」と見分けられない
 */
export interface UntaggedSnap {
  shortId: string;
  title: string;
}

/** 1 本も送っていない */
export class UntaggedSnapError extends Error {
  constructor(readonly untagged: UntaggedSnap[]) {
    super(`${ARTICLE_TAG_STOP_LABELS.message}: ${untagged.map((a) => `「${a.title}」`).join("、")}`);
  }
}

/** 公開リポジトリのファイルが、サイトに出ている記事か */
async function isOnSite(article: RenderedArticle): Promise<boolean> {
  // 計画で衝突していない記事なので、githubSha は今あるファイルの SHA と同じ。null はまだファイルが無い
  if (!article.githubSha) return false;
  const text = await getBlobText(article.githubSha);
  return !toArticleColumns(parseArticle(text), article.path).draft;
}

/** 渡した記事 (`planPush` の `ok` / `unchanged`) のうち、公開すると新しくサイトに出る、タグが空のスナップ */
export async function findUntaggedSnaps(items: readonly { article: Extract<RenderedArticle, { ok: true }> }[]): Promise<UntaggedSnap[]> {
  const candidates = items.map((i) => i.article).filter((a) => a.untaggedSnap);
  const onSite = await mapWithConcurrency(candidates, 8, isOnSite);
  return candidates.filter((_, i) => !onSite[i]).map((a) => ({ shortId: a.shortId, title: a.title || a.path }));
}
