// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { articleDraftKey, articlePatch, isArticlePatchSaved, moveOldArticleDraft } from "@/lib/articles/edit-draft";
import type { ArticleEditFormValues } from "@/lib/articles/edit";
import { dropDraft, putDraft, readDrafts } from "./kept-draft";

const d = (id: string, at: number) => ({ id, at, base: "v1", patch: { body: id } });
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("控えの置き場", () => {
  it("新しい順に並び、同じ id は置き換え、消した分だけ消える", () => {
    putDraft("k", d("a", 1));
    putDraft("k", d("b", 2));
    putDraft("k", { ...d("a", 3), patch: { body: "a2" } });
    expect(readDrafts("k").map((x) => [x.id, x.patch])).toEqual([["a", { body: "a2" }], ["b", { body: "b" }]]);
    dropDraft("k", "a");
    expect(readDrafts("k").map((x) => x.id)).toEqual(["b"]);
    dropDraft("k", "b");
    expect(localStorage.getItem("k")).toBeNull();
  });
  it("壊れた値は控え無し。増え続けない", () => {
    localStorage.setItem("k", "{");
    expect(readDrafts("k")).toEqual([]);
    for (let i = 0; i < 9; i++) putDraft("k", d(`x${i}`, i));
    expect(readDrafts("k").map((x) => x.id)).toEqual(["x8", "x7", "x6", "x5", "x4"]);
  });
  it("控えられなければ false", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(putDraft("k", d("a", 1))).toBe(false);
  });
});

describe("記事の書きかけ", () => {
  const values = { title: "題", body: "本文\n", tags: ["a"], type: "item" } as unknown as ArticleEditFormValues;
  const saved = { values, places: [], related: [] };
  const none = { ...saved, hitokoto: null, reserved: [], numbered: [], reviewed: false };
  it("直した欄だけを持つ", () => {
    expect(articlePatch({ ...none, values: { ...values, body: "直した" } }, saved)).toEqual({ values: { body: "直した" } });
    expect(articlePatch({ ...none, values: { ...values, tags: ["a", "b"] }, related: ["x"] }, saved)).toEqual({ values: { tags: ["a", "b"] }, related: ["x"] });
  });
  it("もう保存されている控えは分かる", () => {
    const now = { ...saved, hitokoto: null, sources: [{ id: "s1", sourceNo: 2 }, { id: "s2", sourceNo: null }], needsReview: false };
    expect(isArticlePatchSaved({ values: { body: "\n本文\r\n" }, numbered: [{ id: "s1", sourceNo: 2 }] }, now)).toBe(true);
    expect(isArticlePatchSaved({ values: { body: "別" } }, now)).toBe(false);
    expect(isArticlePatchSaved({ numbered: [{ id: "s2", sourceNo: 3 }] }, now)).toBe(false);
  });
  it("著者は、直したときだけ控え、「なし」も控える", () => {
    expect(articlePatch({ ...none, author: null }, saved)).toEqual({});
    expect(articlePatch({ ...none, author: "" }, saved)).toEqual({ author: "" });
    const now = { ...saved, author: "ただ", hitokoto: null, sources: [], needsReview: false };
    expect(isArticlePatchSaved({ author: "ただ " }, now)).toBe(true);
    expect(isArticlePatchSaved({ author: "" }, now)).toBe(false);
  });
  it("前の形の控えを引き継ぐ", () => {
    localStorage.setItem("akashic:studio-draft:abc", JSON.stringify({ body: "前の", at: 5, numbered: [] }));
    moveOldArticleDraft("abc");
    expect(localStorage.getItem("akashic:studio-draft:abc")).toBeNull();
    expect(readDrafts(articleDraftKey("abc"))).toEqual([{ id: "old", at: 5, base: null, patch: { values: { body: "前の" } } }]);
  });
});
