/** 作業台の素材 (企画のアイテム) と記事の出典の突き合わせ。純粋関数 (テストあり) */

export interface MaterialSourceRef {
  id: string;
  assetId: string | null;
  url?: string | null;
  sourceNo: number | null;
  status: "applied" | "pending" | "unresolved";
  excerpt: string;
}

/**
 * 素材に対応する出典を 1 つ選ぶ。同じアセットの出典が抜粋ごとに複数あるので、次の順で探す:
 * 1. 抜粋が同じで番号つき  2. 番号つき (アセットが同じ)  3. 抜粋が同じ未反映  4. 未反映 (アセットが同じ)
 *
 * 番号つきを先にするのは、同じアセットなら同じ ^[n] を指せば足りるから (新しい出典を増やさない)。
 * 番号の無い反映済み・未解決は対象にしない (本文の ^[n] とつなげる口が無い)
 */
export function pickMaterialSource(
  item: { asset: { id: string } | null; excerpt: string },
  sources: MaterialSourceRef[]
): MaterialSourceRef | null {
  if (!item.asset) return null;
  const assetId = item.asset.id;
  const same = sources.filter((s) => s.assetId === assetId);
  const numbered = same.filter((s) => s.sourceNo != null);
  const pending = same.filter((s) => s.status === "pending" && s.sourceNo == null);
  const sameExcerpt = (s: MaterialSourceRef) => s.excerpt.trim() === item.excerpt.trim();
  return (
    numbered.find(sameExcerpt) ??
    numbered[0] ??
    pending.find(sameExcerpt) ??
    pending[0] ??
    null
  );
}

/** URL だけの出典 (ネットのページ)。番号つきを先に使う。アセットの出典でも、同じ URL なら番号つきのものを使う */
export function pickWebSource(url: string, sources: MaterialSourceRef[]): MaterialSourceRef | null {
  const same = sources.filter((s) => s.url === url);
  return same.find((s) => s.sourceNo != null) ?? same.find((s) => s.assetId === null && s.status === "pending") ?? null;
}
