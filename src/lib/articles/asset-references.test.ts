import { describe, expect, it } from "vitest";
import { articleIdsNeedingBody, groupAssetReferences, type AssetReferenceRow, type ReferencedChild } from "./asset-references";

const article = (id: string) => ({ id, shortId: `s_${id}`, title: `記事 ${id}`, path: `${id}.md` });
const row = (id: string, assetId: string, over: Partial<AssetReferenceRow> = {}): AssetReferenceRow => ({
  id, assetId, status: "applied", sourceNo: 1, excerpt: "", article: article("a"), ...over,
});
const child = (id: string, position: number): ReferencedChild => ({ id, title: `題 (${position}/3)`, kind: "image", position });
const children = [child("p1", 1), child("p2", 2)];

describe("groupAssetReferences", () => {
  it("写真だけに付いた出典も出し、どの写真かが分かる", () => {
    const [r, ...rest] = groupAssetReferences([row("s1", "p2")], children, new Map([["a", "書いた。^[1]\n\n別の段落。"]]));
    expect(rest).toEqual([]);
    expect(r.article.title).toBe("記事 a");
    expect(r.sources).toEqual([{ id: "s1", status: "applied", sourceNo: 1, child: children[1] }]);
    expect(r.paragraphs).toEqual(["書いた。"]);
  });

  it("同じ記事が本体と写真の両方にあれば 1 件にし、本体を先・写真を番号順に並べる", () => {
    const rows = [row("s1", "p2", { sourceNo: 1 }), row("s2", "p1", { sourceNo: 2 }), row("s3", "blog", { sourceNo: 3 })];
    const out = groupAssetReferences(rows, children, new Map([["a", "全部。^[1]^[2]^[3]\n\n本体だけ。^[3]"]]));
    expect(out).toHaveLength(1);
    expect(out[0].sources.map((s) => [s.sourceNo, s.child?.position ?? null])).toEqual([[3, null], [2, 1], [1, 2]]);
    expect(out[0].paragraphs).toEqual(["全部。", "本体だけ。"]);
  });

  it("記事が違えば分け、渡した順を保つ。未反映は本文を見ずに抜粋を出す", () => {
    const rows = [
      row("s1", "blog", { article: article("b"), status: "pending", sourceNo: null, excerpt: "抜粋" }),
      row("s2", "p1"),
    ];
    expect(articleIdsNeedingBody(rows)).toEqual(["a"]);
    const out = groupAssetReferences(rows, children, new Map());
    expect(out.map((r) => r.article.shortId)).toEqual(["s_b", "s_a"]);
    expect(out[0]).toMatchObject({ paragraphs: [], pendingExcerpts: ["抜粋"] });
    expect(out[1]).toMatchObject({ paragraphs: [], pendingExcerpts: [] });
  });
});
