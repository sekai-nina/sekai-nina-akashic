import { describe, expect, it } from "vitest";
import { assignExtraSources, citeUnsavedSource, protectExtraFootnotes, reconcileUnsaved, restoreExtraFootnotes } from "./extra-sources";
import { normalizeAiBody } from "./templates/shared";

describe("作る前の本文で足した出典", () => {
  it("テンプレートの組み立てで落とされず、記事の番号に付け替わる", () => {
    const body = "牛タン^[1]^[2]\n- 相棒^[3@27:54]\n> 引用^[3@27:39]\n- 別の動画^[4]\n";
    const protectedBody = protectExtraFootnotes(body, new Set([3, 4]));
    // テンプレートの出典は 2 本 (3 と 4 は落とされるはずの番号)
    const rendered = normalizeAiBody(protectedBody, 2);
    expect(rendered).toContain("⟦脚注3@27:54⟧");
    const { add, map } = assignExtraSources(
      [
        { no: 3, assetId: "video", label: "動画", url: "https://www.youtube.com/watch?v=x" },
        { no: 4, assetId: "talk", label: "トーク", url: null },
      ],
      [
        { sourceNo: 1, assetId: "blog" },
        { sourceNo: 2, assetId: "mag" },
      ]
    );
    expect(add.map((a) => [a.assetId, a.sourceNo])).toEqual([
      ["video", 3],
      ["talk", 4],
    ]);
    expect(restoreExtraFootnotes(rendered, map)).toBe("牛タン^[1]^[2]\n- 相棒^[3@27:54]\n> 引用^[3@27:39]\n- 別の動画^[4]\n");
  });

  it("テンプレートの出典に同じアセットがあれば、その番号を使い出典を増やさない", () => {
    const { add, map } = assignExtraSources(
      [{ no: 3, assetId: "video", label: "動画", url: null }],
      [
        { sourceNo: 1, assetId: "blog" },
        { sourceNo: 2, assetId: "video" },
      ]
    );
    expect(add).toEqual([]);
    expect(restoreExtraFootnotes("相棒⟦脚注3@27:54⟧", map)).toBe("相棒^[2@27:54]");
  });

  it("番号がずれた (テンプレートの出典が増えた) ときも続きの番号に付け替える", () => {
    const { add, map } = assignExtraSources(
      [{ no: 3, assetId: "video", label: "動画", url: null }],
      [
        { sourceNo: 1, assetId: "a" },
        { sourceNo: 2, assetId: "b" },
        { sourceNo: 3, assetId: "c" },
      ]
    );
    expect(add[0].sourceNo).toBe(4);
    expect(restoreExtraFootnotes(protectExtraFootnotes("x^[3@1:28]", new Set([3])), map)).toBe("x^[4@1:28]");
  });

  it("対応の無い印は外す", () => {
    expect(restoreExtraFootnotes("x⟦脚注9⟧y", new Map())).toBe("xy");
  });
});

describe("作る前の本文の出典の番号", () => {
  const template = [
    { sourceNo: 1, assetId: "blog", label: "ブログ", url: null },
    { sourceNo: 2, assetId: "video", label: "動画", url: null },
  ];
  it("テンプレートの出典にある動画はその番号、無い動画は続きの番号で足す", () => {
    expect(citeUnsavedSource(template, [], { assetId: "video", label: "動画", url: null }).no).toBe(2);
    const first = citeUnsavedSource(template, [], { assetId: "other", label: "別", url: "https://www.youtube.com/watch?v=o" });
    expect(first.no).toBe(3);
    // 同じ動画は 1 つ (2 回目も同じ番号で、出典を増やさない)
    const again = citeUnsavedSource(template, first.extras, { assetId: "other", label: "別", url: null });
    expect(again).toEqual({ no: 3, extras: first.extras });
  });

  it("素材が増減したら、本文の番号をアセットで付け替える (時刻は残す)", () => {
    const extras = [{ no: 3, assetId: "other", label: "別", url: null }];
    const after = [
      { sourceNo: 1, assetId: "new", label: "新しい素材", url: null },
      { sourceNo: 2, assetId: "blog", label: "ブログ", url: null },
      { sourceNo: 3, assetId: "other", label: "別", url: null },
    ];
    const r = reconcileUnsaved("a^[1] b^[2@1:28] c^[3@27:54] d^[9]", template, extras, after);
    // blog 1→2、video は外れたので足した出典 4、other はテンプレートに入ったので 3 (足した出典から外す)
    expect(r.body).toBe("a^[2] b^[4@1:28] c^[3@27:54] d^[9]");
    expect(r.extras).toEqual([{ no: 4, assetId: "video", label: "動画", url: null }]);
  });
});
