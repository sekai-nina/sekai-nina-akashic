import type { ArticleTemplate } from "@prisma/client";
import type { DossierMaterials } from "@/lib/domain/dossier-materials";
import { meetGreetLead } from "@/lib/meetgreet/article";
import { TemplateInputError } from "./errors";
import { classifyMaterials, quotedBlogs, type RenderedArticle } from "./render";
import type { GuideFacts } from "./shape-guide";
import { liveLead, performanceColumns, type LivePerformanceInput } from "./templates/live";
import { renderQuoteBlogArticle } from "./templates/quote-blog";

/** 記事の器。ミーグリ・ライブだけ */
export type GuideTarget =
  | { kind: "meetgreet"; date: string; format: "online" | "real" }
  | { kind: "live"; name: string; performances: LivePerformanceInput[] };

/**
 * 記事の形の案内の、灰色の行に出す値。純粋関数。
 *
 * **数え方を別に作らない。** 記事を作るときと同じ関数で素材を分けて数えるので、案内と、できる記事がずれない
 * (スタッフのブログの抜粋は「本人の感想」に入らない、文章のブログは「関連メディア」に出ない、など)
 */
export function guideFacts(input: {
  template: ArticleTemplate | null;
  /** 企画のアイテムの数 */
  itemCount: number;
  /** 企画の場所候補の数 (記事に出せないものも) */
  placeCount: number;
  materials: DossierMaterials;
  /** 本文に載るレポ (企画に入れた X と、採用したレポ) */
  reports: string[];
  hasSketch: boolean;
  target: GuideTarget | null;
}): GuideFacts {
  const { template, materials, target } = input;
  const { blogs, talks } = classifyMaterials(materials.assets);
  // 物・おでかけは、文章のトークを関連メディアに出さない (テンプレートの `mediaTalks` と同じ)
  const media = [...(target ? talks : talks.filter((a) => a.kind !== "text")), ...blogs.flatMap((b) => b.images)];
  const nina = media.filter((a) => a.ninaAppears).length;
  const quote = template === "quote_blog" ? quoteFacts(input) : null;
  return {
    materials: input.itemCount,
    lead: target?.kind === "meetgreet" ? meetGreetLead(target) : target?.kind === "live" ? liveLead(target) : (quote?.lead ?? null),
    excerpts: quote ? quote.excerpts : quotedBlogs(blogs).reduce((n, b) => n + b.excerpts.length, 0),
    excerptProblem: quote?.problem ?? null,
    reports: input.reports.length,
    media: { nina, other: media.length - nina + materials.tiktoks.length },
    image: target && input.hasSketch ? "sketch" : materials.dossierThumb ? "thumb" : !target && materials.firstImage ? "first" : null,
    links: materials.links.length,
    // メモ (内部の注意書き) は画面に送らない
    places: materials.places.map(({ note: _note, ...p }) => p),
    hiddenPlaces: input.placeCount - materials.places.length,
    performances: target?.kind === "live" ? target.performances.length : 0,
    performanceColumns: target?.kind === "live" && target.performances.length ? performanceColumns(target.performances).headers : [],
  };
}

/** 言葉（ブログ）は、記事を作れるかどうかまで本物の組み立てに聞く */
function quoteFacts({ materials }: { materials: DossierMaterials }): { lead: string | null; excerpts: number; problem: string | null } {
  let article: RenderedArticle;
  try {
    article = renderQuoteBlogArticle({
      // 題・日付は frontmatter に載るだけで、冒頭の文と引用には関わらない
      dossier: { id: "", title: "", updatedAt: "", itemCount: 0 },
      assets: materials.assets,
      reports: [],
      tiktoks: [],
      thumbnailUrl: null,
      places: [],
      today: "",
    });
  } catch (e) {
    if (!(e instanceof TemplateInputError)) throw e;
    // 抜粋がまだ 1 つも無いのは、これから入れるだけ。入れたのに使えないときだけ、わけを出す
    return { lead: null, excerpts: 0, problem: materials.assets.some((a) => a.excerpts.length) ? e.message : null };
  }
  return { lead: article.body.split("\n")[0], excerpts: article.parts.quotes.reduce((n, q) => n + q.excerpts.length, 0), problem: null };
}
