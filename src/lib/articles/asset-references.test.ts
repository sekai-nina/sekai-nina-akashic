import { describe, expect, it } from "vitest";
import { articleIdsNeedingBody, groupAssetReferences, matchArticleQuotes, type AssetReferenceRow, type ReferencedChild } from "./asset-references";

const article = (id: string) => ({ id, shortId: `s_${id}`, title: `記事 ${id}`, path: `${id}.md`, draft: false, sources: [{ id: "s1" }] });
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
    const out = groupAssetReferences(rows, children, new Map([["a", "写真だけ。^[1]\n\n本体と写真。^[2]^[3@1:20]"]]));
    expect(out).toHaveLength(1);
    expect(out[0].sources.map((s) => [s.sourceNo, s.child?.position ?? null])).toEqual([[3, null], [2, 1], [1, 2]]);
    expect(out[0].paragraphs).toEqual(["写真だけ。", "本体と写真。"]);
  });

  it("一部の出典だけ本文に ^[n] が無ければ、その番号を返す", () => {
    const [r] = groupAssetReferences([row("s1", "blog", { sourceNo: 3 }), row("s2", "p1")], children, new Map([["a", "写真の話。^[1]^[13]"]]));
    expect(r.paragraphs).toEqual(["写真の話。"]);
    expect(r.uncitedNos).toEqual([3]);
  });

  it("記事が違えば分け、渡した順を保つ。未反映は抜粋を出す", () => {
    const rows = [
      row("s1", "blog", { article: article("b"), status: "pending", sourceNo: null, excerpt: "抜粋" }),
      row("s2", "p1"),
    ];
    expect(articleIdsNeedingBody(rows)).toEqual(["b", "a"]);
    const out = groupAssetReferences(rows, children, new Map());
    expect(out.map((r) => r.article.shortId)).toEqual(["s_b", "s_a"]);
    expect(out[0]).toMatchObject({ paragraphs: [], pendingExcerpts: ["抜粋"] });
    expect(out[1]).toMatchObject({ paragraphs: [], uncitedNos: [1], pendingExcerpts: [] });
  });
});

describe("matchArticleQuotes", () => {
  const texts = [{ id: "t1", content: "朝は早起きしてパンを焼きました。\n\n昼は川べりを散歩しました。" }];
  const match = (body: string, rows = [row("s1", "blog")]) => matchArticleQuotes(groupAssetReferences(rows, children, new Map([["a", body]])), texts);
  const other = { ...article("a"), sources: [{ id: "s1" }, { id: "elsewhere" }] };

  it("番号の無い引用を右の欄に出し、本文の範囲を返す", () => {
    const { references, ranges } = match("名言を紹介する。\n\n>{q}朝は早起きして  \n>パンを焼きました。{/q}\n\n> 昼は川べりを散歩しました。");
    expect(references[0].quoted).toEqual(["朝は早起きして\nパンを焼きました。", "昼は川べりを散歩しました。"]);
    expect(ranges.t1.map((r) => texts[0].content.slice(r.start, r.end))).toEqual(["朝は早起きしてパンを焼きました。", "昼は川べりを散歩しました。"]);
    expect(ranges.t1[0].article).toEqual({ shortId: "s_a", title: "記事 a", draft: false });
  });

  it("本文に見つからなくても、出典がこの素材だけなら言葉は出す。印は付けない", () => {
    const { references, ranges } = match("> 夜は星を眺めていたと話していました。");
    expect(references[0].quoted).toEqual(["夜は星を眺めていたと話していました。"]);
    expect(ranges).toEqual({});
  });

  it("出典がほかにもある記事では、どこから来たか分からない引用を出さない。見つかったものは出す", () => {
    const { references } = match("> 夜は星を眺めていたと話していました。\n\n> 昼は川べりを散歩しました。", [row("s1", "blog", { article: other })]);
    expect(references[0].quoted).toEqual(["昼は川べりを散歩しました。"]);
  });

  it("番号の付いた引用は段落に出ているので重ねない。本文の印は付ける", () => {
    const { references, ranges } = match("> 昼は川べりを散歩しました。\n*引用: 見本*^[1]");
    expect(references[0].paragraphs).toHaveLength(1);
    expect(references[0].quoted).toEqual([]);
    expect(ranges.t1).toHaveLength(1);
  });

  it("ほかの出典の番号が付いた引用は、同じ言葉があっても当てない", () => {
    const { references, ranges } = match("> 昼は川べりを散歩しました。^[2]", [row("s1", "blog", { article: other })]);
    expect(references[0].quoted).toEqual([]);
    expect(ranges).toEqual({});
  });

  it("未反映の出典の記事でも、もう引用していれば印を付ける。見つからない引用は出さない", () => {
    const pending = [row("s1", "blog", { status: "pending", sourceNo: null })];
    expect(match("> 昼は川べりを散歩しました。", pending).ranges.t1).toHaveLength(1);
    expect(match("> 夜は星を眺めていたと話していました。", pending).references[0].quoted).toEqual([]);
  });
});
