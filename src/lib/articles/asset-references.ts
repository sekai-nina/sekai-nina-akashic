import type { ArticleSourceStatus, AssetKind } from "@prisma/client";
import { paragraphsCiting } from "./footnotes";

/** 出典が付いている子アセット (ブログの写真など)。`position` は親の画面での番号 (1 始まり) */
export interface ReferencedChild {
  id: string;
  title: string;
  kind: AssetKind;
  position: number;
}

export interface AssetReferenceRow {
  id: string;
  assetId: string | null;
  status: ArticleSourceStatus;
  sourceNo: number | null;
  excerpt: string;
  article: { id: string; shortId: string; title: string; path: string };
}

/** アセット詳細の「記事での参照」の 1 件 = 記事 1 本 */
export interface ArticleReferenceForAsset {
  article: { shortId: string; title: string; path: string };
  /** この記事の出典。アセット自身に付いたものが先、子に付いたものは子の番号順 */
  sources: {
    id: string;
    status: ArticleSourceStatus;
    sourceNo: number | null;
    /** 子アセットに付いた出典なら、その子。アセット自身なら null */
    child: ReferencedChild | null;
  }[];
  /** 本文でこれらの出典を参照している段落 (applied のみ)。本文に出てくる順 */
  paragraphs: string[];
  /** 反映済みなのに、本文にまだ ^[n] が無い番号 */
  uncitedNos: number[];
  /** 未反映の出典の抜粋 */
  pendingExcerpts: string[];
}

const isCitable = (r: Pick<AssetReferenceRow, "status" | "sourceNo">): r is { status: "applied"; sourceNo: number } =>
  r.status === "applied" && r.sourceNo != null;

/** 段落を切り出すのに本文が要る記事 */
export function articleIdsNeedingBody(rows: readonly AssetReferenceRow[]): string[] {
  return [...new Set(rows.filter(isCitable).map((r) => r.article.id))];
}

/**
 * 出典の行を記事ごとにまとめる。同じ記事が本体と写真の両方を出典にしていても 1 件にし、
 * 1 つの段落が複数の出典を指していても 1 回だけ出す。記事の並びは `rows` に出てきた順
 */
export function groupAssetReferences(
  rows: readonly AssetReferenceRow[],
  children: readonly ReferencedChild[],
  bodies: ReadonlyMap<string, string>
): ArticleReferenceForAsset[] {
  const childById = new Map(children.map((c) => [c.id, c]));
  const byArticle = new Map<string, AssetReferenceRow[]>();
  for (const r of rows) {
    const list = byArticle.get(r.article.id);
    if (list) list.push(r);
    else byArticle.set(r.article.id, [r]);
  }
  return [...byArticle.values()].map((list) => {
    const { id: articleId, shortId, title, path } = list[0].article;
    const sources = list
      .map((r) => ({ row: r, child: (r.assetId && childById.get(r.assetId)) || null }))
      .sort((a, b) => (a.child?.position ?? 0) - (b.child?.position ?? 0));
    const body = bodies.get(articleId) ?? "";
    const nos = sources.flatMap(({ row }) => (isCitable(row) ? [row.sourceNo] : []));
    return {
      article: { shortId, title, path },
      sources: sources.map(({ row, child }) => ({ id: row.id, status: row.status, sourceNo: row.sourceNo, child })),
      paragraphs: paragraphsCiting(body, nos),
      uncitedNos: nos.filter((no) => paragraphsCiting(body, no).length === 0),
      pendingExcerpts: [
        ...new Set(sources.flatMap(({ row }) => (row.status !== "applied" && row.excerpt ? [row.excerpt] : []))),
      ],
    };
  });
}
