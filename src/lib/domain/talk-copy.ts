/**
 * AI の案に、渡した素材・出典のトーク (有料のメッセージ) の文の写しが無いかを確かめる。
 * 突き合わせの規則は `src/lib/article-workflow/talk-copy.ts` (純粋関数)。
 *
 * **検査するのは AI の案だけ。** 人が自分で書いた本文の保存では呼ばない。
 */

import { Prisma, type TextType } from "@prisma/client";
import { withClearance } from "@/lib/db";
import { normalizeText } from "@/lib/utils";
import { isTalk, type ArticleAssetInput } from "@/lib/article-workflow/render";
import { detectTalkCopies, type TalkCopy, type TalkText } from "@/lib/article-workflow/talk-copy";
import { entityClearanceWhere } from "./entities";

/** 突き合わせる本文の種類 (題・人のメモは見ない) */
const TEXT_TYPES: TextType[] = ["message_body", "body", "transcript", "description", "ocr", "extracted"];
/** 公開の文を引くときの上限 (重なりの数・当たった本文の数)。超えた分は写しのまま残る (止める側に倒す) */
const MAX_PUBLIC_PHRASES = 20;
const MAX_PUBLIC_TEXTS = 60;

/** 企画の素材のうちトークの本文と抜粋 (本文の無い動画のトークは、人が書き起こした抜粋にだけ文がある) */
export function talkTextsOf(assets: readonly ArticleAssetInput[]): TalkText[] {
  return assets
    .filter(isTalk)
    .flatMap((a) => [a.text ?? "", ...a.excerpts].filter((t) => t.trim()).map((text) => ({ label: a.title, text })));
}

export interface TalkCopyScope {
  /** AI に渡した素材・本文の出典のアセット。トークかどうかはここで見分ける */
  assetIds: readonly string[];
  /** 手元にあるトークの文 (`talkTextsOf`) */
  talks?: readonly TalkText[];
  /** AI に渡す前からあった文 (組み込みの、足す前の本文)。ここにある重なりは人の本文なので数えない */
  baseline?: string;
}

/**
 * `proposal` (AI の案) の中の、トークの文とほぼ同じ所。無ければ空。
 * 読めるのは利用者のクリアランスまで (AI に渡した素材も同じ範囲なので、渡したものはすべて見る)
 */
export async function findTalkCopies(
  user: { clearance: string },
  proposal: string,
  scope: TalkCopyScope
): Promise<TalkCopy[]> {
  const ids = [...new Set(scope.assetIds)];
  const assets = ids.length
    ? await withClearance(user.clearance, (tx) =>
        tx.asset.findMany({
          where: { id: { in: ids } },
          select: {
            title: true,
            sourceRecords: {
              select: { sourceKind: true, title: true, url: true },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              take: 1,
            },
            texts: { where: { textType: { in: TEXT_TYPES } }, select: { textType: true, content: true } },
          },
        })
      )
    : [];
  const talks: TalkText[] = [...(scope.talks ?? [])];
  const publicTexts: string[] = [];
  for (const a of assets) {
    const s = a.sourceRecords[0];
    const source = s ? { kind: s.sourceKind, title: s.title, url: s.url, publishedAt: null } : null;
    const talk =
      a.texts.some((t) => t.textType === "message_body") || isTalk({ title: a.title, source } as ArticleAssetInput);
    for (const t of a.texts) {
      if (talk) talks.push({ label: a.title, text: t.content });
      else if (source?.url) publicTexts.push(t.content);
    }
  }

  const found = detectTalkCopies(proposal, talks, { publicTexts, baseline: scope.baseline });
  if (found.length === 0) return [];
  // 重なりがあったときだけ、固有名詞とほかの公開の文を引く
  const [names, others] = await Promise.all([properNouns(user.clearance), publicTextsWith(user.clearance, found)]);
  return detectTalkCopies(proposal, talks, {
    names,
    publicTexts: [...publicTexts, ...others],
    baseline: scope.baseline,
  });
}

/**
 * エンティティの名前と別名、曲名。作品名・キャラクター名はタグにしか無いので、タグも入れる
 * (普通の言葉のタグもあるが、除くのは 12 字すべてが名前・日付・助詞のときだけなので、文は見逃さない)
 */
async function properNouns(clearance: string): Promise<string[]> {
  const [entities, songs] = await withClearance(clearance, async (tx) => [
    await tx.entity.findMany({
      where: entityClearanceWhere(clearance),
      select: { canonicalName: true, aliases: true },
    }),
    await tx.song.findMany({ select: { title: true } }),
  ] as const);
  return [
    ...entities.flatMap((e) => [
      e.canonicalName,
      ...(Array.isArray(e.aliases) ? e.aliases.filter((x): x is string => typeof x === "string") : []),
    ]),
    ...songs.map((s) => s.title),
  ];
}

/** 重なりを含む公開の文 (Web から取り込んだブログ・記事の本文)。索引で候補を引き、同じ文かは突き合わせで見る */
async function publicTextsWith(clearance: string, copies: readonly TalkCopy[]): Promise<string[]> {
  const phrases = [
    ...new Set(copies.map((c) => normalizeText(c.text.replace(/\^\[[^\]]*\]/g, "")).trim()).filter(Boolean)),
  ].slice(0, MAX_PUBLIC_PHRASES);
  if (phrases.length === 0) return [];
  const match = Prisma.join(phrases.map((p) => Prisma.sql`t."normalizedContent" &@ ${p}`), " OR ");
  const rows = await withClearance(clearance, (tx) =>
    tx.$queryRaw<{ content: string }[]>(Prisma.sql`
      SELECT t."content"
      FROM "AssetText" t JOIN "Asset" a ON a."id" = t."assetId"
      WHERE (${match}) AND t."textType" = 'body' AND a."sourceType" = 'web'
      LIMIT ${MAX_PUBLIC_TEXTS}`)
  );
  return rows.map((r) => r.content);
}
