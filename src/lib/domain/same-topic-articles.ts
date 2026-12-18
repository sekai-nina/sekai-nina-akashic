/**
 * スナップ (attribute) の作業台の「同じ話題の記事」(`docs/article-studio-design.md`)。
 *
 * スナップは 1 本の記事に後から事実が足されていく型なので、新しく作る前に既存の記事があるかを確かめたい。
 * 手書きの記事はほとんど企画を持たないので、企画からはたどれない。題の部分一致とタグの重なりで探す。
 * `Article` は保護テーブルではない (題・タグは誰にでも見える。`getArticleTitleIndex` と同じ)
 */

import type { ArticleType } from "@prisma/client";
import { prisma } from "@/lib/db";

export interface SameTopicCandidate {
  id: string;
  shortId: string;
  title: string;
  type: ArticleType | null;
  tags: string[];
  draft: boolean;
  dossierId: string | null;
}

export interface SameTopicArticle extends SameTopicCandidate {
  /** 題が一致したか (タグだけの一致なら false) */
  titleMatch: boolean;
  /** 重なったタグ */
  sharedTags: string[];
}

/** 出す上限 */
const LIMIT = 8;
/** これより多くの記事に付いているタグ (「家族」「ブログ」など) は 1 つ重なっただけでは同じ話題としない */
const RARE_TAG_MAX = 8;

/** 企画の題から話題の語を取る (`「ボウリング」の記事` → `ボウリング`) */
export function topicKeyword(dossierTitle: string): string {
  return dossierTitle
    .replace(/[「」『』]/g, "")
    .replace(/(の)?(スナップ)?(の)?記事$/, "")
    .replace(/(の)?スナップ$/, "")
    .trim();
}

/**
 * 候補から同じ話題の記事を選んで並べる (DB に触らない)。
 * - 題: 語が題に含まれる / 題が語に含まれる (どちらも 2 文字以上)。1 文字の題 (「犬」など) は誤爆が多いので語と完全一致だけ
 * - タグ: 今の記事のタグと、珍しいタグ (付いている記事が `RARE_TAG_MAX` 本以下) が 1 つ、またはタグが 2 つ以上重なる
 * - 一覧の記事 (「【1年目】ブログ一覧」など) は出さない
 * 題の一致を先に、次に重なったタグの多い順
 */
export function matchSameTopic(
  keywords: string[],
  tags: string[],
  candidates: SameTopicCandidate[],
  excludeId: string | null
): SameTopicArticle[] {
  const kws = [...new Set(keywords.map((k) => k.trim()).filter((k) => k.length >= 2))];
  const tagSet = new Set(tags);
  const freq = new Map<string, number>();
  for (const c of candidates) for (const t of c.tags) freq.set(t, (freq.get(t) ?? 0) + 1);
  const out: SameTopicArticle[] = [];
  for (const c of candidates) {
    if (c.id === excludeId || !c.title || c.title.includes("一覧")) continue;
    const titleMatch = kws.some((k) =>
      c.title.length >= 2 ? c.title.includes(k) || k.includes(c.title) : c.title === k
    );
    const sharedTags = c.tags.filter((t) => tagSet.has(t));
    const tagMatch = sharedTags.length >= 2 || sharedTags.some((t) => (freq.get(t) ?? 0) <= RARE_TAG_MAX);
    if (titleMatch || tagMatch) out.push({ ...c, titleMatch, sharedTags });
  }
  out.sort(
    (a, b) =>
      Number(b.titleMatch) - Number(a.titleMatch) ||
      b.sharedTags.length - a.sharedTags.length ||
      a.title.localeCompare(b.title, "ja")
  );
  return out.slice(0, LIMIT);
}

function toTags(json: unknown): string[] {
  return Array.isArray(json) ? json.filter((t): t is string => typeof t === "string") : [];
}

/** 全記事の題とタグ (600 本ほど) を読んで突き合わせる */
export async function listSameTopicArticles(input: {
  dossierTitle: string;
  article: { id: string; title: string; tags: string[] } | null;
}): Promise<SameTopicArticle[]> {
  const rows = await prisma.article.findMany({
    select: { id: true, shortId: true, title: true, type: true, tags: true, draft: true, dossierId: true },
    orderBy: { shortId: "asc" },
  });
  const candidates = rows.map((r) => ({ ...r, tags: toTags(r.tags) }));
  const keywords = [topicKeyword(input.dossierTitle), input.article?.title ?? ""];
  return matchSameTopic(keywords, input.article?.tags ?? [], candidates, input.article?.id ?? null);
}
