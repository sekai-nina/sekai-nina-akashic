import type { ArticleSourceStatus, AssetKind } from "@prisma/client";
import { paragraphsCiting } from "./footnotes";
import { articleQuotes, locateQuote, quoteHaystack, type ArticleQuote } from "./quoted-passages";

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
  article: { id: string; shortId: string; title: string; path: string; draft: boolean; /** この記事の出典全部 (見えるもの) */ sources: { id: string }[] };
}

/** アセット詳細の「記事での参照」の 1 件 = 記事 1 本 */
export interface ArticleReferenceForAsset {
  article: { shortId: string; title: string; path: string; draft: boolean };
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
  /** `paragraphs` に出ていない、記事が引用している言葉。記事に書かれた順 (`matchArticleQuotes` が入れる) */
  quoted: string[];
  /** 反映済みなのに、本文にまだ ^[n] が無い番号 */
  uncitedNos: number[];
  /** 未反映の出典の抜粋 */
  pendingExcerpts: string[];
}

/** 素材の本文と突き合わせる前の形。記事の引用を全部持つ */
export interface UnmatchedReference extends Omit<ArticleReferenceForAsset, "quoted"> {
  quotes: ArticleQuote[];
  /** 記事の出典が、この素材 (と子) だけ。番号の無い引用も、この素材からのものとみなせる */
  soleSource: boolean;
}

/** 本文のうち、記事に引用済みの範囲。位置は content の添字 */
export interface QuotedRange {
  start: number;
  end: number;
  article: { shortId: string; title: string; draft: boolean };
}

const isCitable = (r: Pick<AssetReferenceRow, "status" | "sourceNo">): r is { status: "applied"; sourceNo: number } =>
  r.status === "applied" && r.sourceNo != null;

/** 段落と引用を切り出すのに本文が要る記事。未反映でも、もう引用していることがあるので全部 */
export function articleIdsNeedingBody(rows: readonly AssetReferenceRow[]): string[] {
  return [...new Set(rows.map((r) => r.article.id))];
}

/**
 * 出典の行を記事ごとにまとめる。同じ記事が本体と写真の両方を出典にしていても 1 件にし、
 * 1 つの段落が複数の出典を指していても 1 回だけ出す。記事の並びは `rows` に出てきた順
 */
export function groupAssetReferences(
  rows: readonly AssetReferenceRow[],
  children: readonly ReferencedChild[],
  bodies: ReadonlyMap<string, string>
): UnmatchedReference[] {
  const childById = new Map(children.map((c) => [c.id, c]));
  const byArticle = new Map<string, AssetReferenceRow[]>();
  for (const r of rows) {
    const list = byArticle.get(r.article.id);
    if (list) list.push(r);
    else byArticle.set(r.article.id, [r]);
  }
  return [...byArticle.values()].map((list) => {
    const { id: articleId, shortId, title, path, draft, sources: allSources } = list[0].article;
    const sources = list
      .map((r) => ({ row: r, child: (r.assetId && childById.get(r.assetId)) || null }))
      .sort((a, b) => (a.child?.position ?? 0) - (b.child?.position ?? 0));
    const body = bodies.get(articleId) ?? "";
    const nos = sources.flatMap(({ row }) => (isCitable(row) ? [row.sourceNo] : []));
    return {
      article: { shortId, title, path, draft },
      sources: sources.map(({ row, child }) => ({ id: row.id, status: row.status, sourceNo: row.sourceNo, child })),
      paragraphs: paragraphsCiting(body, nos),
      uncitedNos: nos.filter((no) => paragraphsCiting(body, no).length === 0),
      quotes: articleQuotes(body),
      soleSource: nos.length > 0 && list.length >= allSources.length,
      pendingExcerpts: [
        ...new Set(sources.flatMap(({ row }) => (row.status !== "applied" && row.excerpt ? [row.excerpt] : []))),
      ],
    };
  });
}

/**
 * 記事の引用を、画面に出ている本文 (素材自身と子) に当てる。
 *
 * - `ranges`: テキスト id → 引用済みの範囲。当たったものだけ
 * - `references[].quoted`: 右の欄に出す言葉。本文に当たったものと、当たらなくても番号か「出典がこれだけ」で
 *   この素材のものと分かるもの。出典がほかにもある記事の、どこから来たか分からない引用は出さない
 */
export function matchArticleQuotes(
  refs: readonly UnmatchedReference[],
  texts: readonly { id: string; content: string }[]
): { references: ArticleReferenceForAsset[]; ranges: Record<string, QuotedRange[]> } {
  const ranges: Record<string, QuotedRange[]> = {};
  const hays = refs.some((r) => r.quotes.length > 0) ? texts.map((t) => ({ id: t.id, hay: quoteHaystack(t.content) })) : [];
  const references = refs.map(({ quotes, soleSource, ...ref }) => {
    const { shortId, title, path, draft } = ref.article;
    const nos = new Set(ref.sources.flatMap((s) => (isCitable(s) ? [s.sourceNo] : [])));
    const quoted: string[] = [];
    for (const q of quotes) {
      // ほかの出典の番号が付いた引用は、同じあいさつなどがこの素材にもあっても、ここからの引用ではない
      if (q.nos.length > 0 && !q.nos.some((no) => nos.has(no))) continue;
      let located = false;
      for (const { id, hay } of hays) {
        for (const r of locateQuote(q.text, hay)) {
          located = true;
          (ranges[id] ??= []).push({ ...r, article: { shortId, title: title || path, draft } });
        }
      }
      // 番号の付いた引用は `paragraphs` にもう出ている
      if (q.nos.length > 0) continue;
      if (located || (soleSource && !q.callout)) quoted.push(q.text);
    }
    return { ...ref, quoted: [...new Set(quoted)] };
  });
  return { references, ranges };
}
