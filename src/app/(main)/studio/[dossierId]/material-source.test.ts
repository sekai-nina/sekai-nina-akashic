import { describe, expect, it } from "vitest";
import { pickMaterialSource, type MaterialSourceRef } from "./material-source";

const src = (over: Partial<MaterialSourceRef>): MaterialSourceRef => ({
  id: "s",
  assetId: "a1",
  sourceNo: null,
  status: "applied",
  excerpt: "",
  ...over,
});

describe("pickMaterialSource", () => {
  it("アセットの無い素材 (外部リンク) は対応しない", () => {
    expect(pickMaterialSource({ asset: null, excerpt: "" }, [src({ sourceNo: 1 })])).toBeNull();
  });

  it("抜粋が同じ番号つきの出典を先に選ぶ", () => {
    const sources = [src({ id: "x", sourceNo: 1, excerpt: "別" }), src({ id: "y", sourceNo: 2, excerpt: "同じ" })];
    expect(pickMaterialSource({ asset: { id: "a1" }, excerpt: "同じ" }, sources)?.id).toBe("y");
  });

  it("抜粋が違っても、同じアセットの番号つきがあればそれを指す", () => {
    const sources = [src({ id: "x", sourceNo: 3, excerpt: "別" }), src({ id: "p", status: "pending", excerpt: "同じ" })];
    expect(pickMaterialSource({ asset: { id: "a1" }, excerpt: "同じ" }, sources)?.id).toBe("x");
  });

  it("番号つきが無ければ未反映の出典を選ぶ", () => {
    const sources = [src({ id: "u", status: "unresolved" }), src({ id: "p", status: "pending" })];
    expect(pickMaterialSource({ asset: { id: "a1" }, excerpt: "" }, sources)?.id).toBe("p");
  });

  it("番号の無い反映済み・ほかのアセットの出典は選ばない", () => {
    const sources = [src({ id: "n" }), src({ id: "o", assetId: "a2", sourceNo: 1 })];
    expect(pickMaterialSource({ asset: { id: "a1" }, excerpt: "" }, sources)).toBeNull();
  });
});
