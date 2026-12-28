import { describe, expect, it } from "vitest";
import { hitokotoFingerprint } from "./hitokoto";
import { batchMarkdown, batchMarks, batchSkip, onlyAddsHitokoto, unreportedUsage, type HitokotoBatchItem } from "./hitokoto-batch";

const title = "好きなおでんの具";
const body = "- 一番は**餅巾着**^[1]\n- 大根も好き\n";
const item = (over: Partial<HitokotoBatchItem> = {}): HitokotoBatchItem => ({ shortId: "a", title, bodyHash: hitokotoFingerprint(title, body), hitokoto: "一番は餅巾着", evidence: "一番は餅巾着", concern: "", marks: [], ...over });
const article = { type: "attribute", title, body, draft: false, needsReview: false, hitokoto: null, hitokotoBodyHash: null };
const answer = { hitokoto: "一番は餅巾着", raw: "一番は餅巾着", evidence: "一番は餅巾着", concern: "", copies: [] };

describe("batchMarks", () => {
  it("脚注や飾りを除いて根拠が本文にあり、注意も無ければ印を付けない", () => {
    expect(batchMarks({ body }, answer)).toEqual([]);
  });
  it("誤解の注意・本文に無い根拠・使えない答え・トークの写しに印を付ける", () => {
    expect(batchMarks({ body }, { ...answer, concern: "時期が分からない" })).toEqual(["AI の注意: 時期が分からない"]);
    expect(batchMarks({ body }, { ...answer, evidence: "一番はちくわ" })).toEqual(["根拠の文が本文に見つからない"]);
    expect(batchMarks({ body }, { ...answer, hitokoto: null, raw: "あ".repeat(17) })[0]).toContain("16 字まで");
    expect(batchMarks({ body }, { ...answer, copies: [{}] })[0]).toContain("（入れない）");
    expect(batchMarks({ body }, { ...answer, copies: null })[0]).toContain("（入れない）");
  });
  it("「なし」の理由は印にしない", () => {
    expect(batchMarks({ body }, { ...answer, hitokoto: "", raw: "なし", concern: "答えが 2 つある" })).toEqual([]);
  });
});

describe("batchSkip", () => {
  it("一覧を作ったときと同じ本文の、まだ書いていない公開中のスナップにだけ入れる", () => {
    expect(batchSkip(item(), article)).toBeNull();
    expect(batchSkip(item({ hitokoto: "" }), article)).toBeNull();
    expect(batchSkip(item(), { ...article, body: "- 一番は大根" })).toBe("changed");
    expect(batchSkip(item(), { ...article, hitokoto: "" })).toBe("written");
    expect(batchSkip(item(), { ...article, draft: true })).toBe("not_public");
    expect(batchSkip(item(), { ...article, needsReview: true })).toBe("needs_review");
    expect(batchSkip(item(), { ...article, type: "item" })).toBe("not_found");
    expect(batchSkip(item(), undefined)).toBe("not_found");
  });
  it("使えない答え・トークの文と同じ所がある答えは入れない", () => {
    expect(batchSkip(item({ hitokoto: null }), article)).toBe("unusable");
    // 人が一覧の言葉を直したら、印が残っていても入れる
    expect(batchSkip(item({ marks: ["使えない答え（入れない）"] }), article)).toBeNull();
    expect(batchSkip(item({ hitokoto: "あ".repeat(17) }), article)).toBe("unusable");
  });
});

it("unreportedUsage: 申告した分を引いた残りだけを返す", () => {
  const u = (n: number) => ({ inputTokens: n * 10, cachedInputTokens: 0, outputTokens: n, requests: n });
  const b = { model: "m", createdAt: "", items: [], usage: u(5) };
  expect(unreportedUsage(b)).toEqual(u(5));
  expect(unreportedUsage({ ...b, reported: u(3) })).toEqual(u(2));
  expect(unreportedUsage({ ...b, reported: u(5) })).toBeNull();
});

it("onlyAddsHitokoto: 足すのが hitokoto の 1 行だけのときに真", () => {
  const before = "---\ntitle: a\ntags: []\n---\n本文\n";
  const after = before.replace("tags: []", "hitokoto: 一番は餅巾着\ntags: []");
  expect(onlyAddsHitokoto(before, after)).toBe(true);
  expect(onlyAddsHitokoto(before, before)).toBe(false);
  expect(onlyAddsHitokoto(before, after.replace("title: a", "title: b"))).toBe(false);
  expect(onlyAddsHitokoto(before, before.replace("tags: []", "updated_at: x\ntags: []"))).toBe(false);
});

it("batchMarkdown: 印の付いたものを先に、理由と一緒に出す", () => {
  const md = batchMarkdown(
    { model: "m", createdAt: "", usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, requests: 2 }, items: [item(), item({ shortId: "b", title: "a|b", hitokoto: "", note: "時期が出ない" })] },
    0.4,
  );
  expect(md).toContain("2 本（ひとことあり 1・なし 1・印 1）");
  expect(md.indexOf("a\\|b")).toBeLessThan(md.indexOf(title));
  expect(md).toContain("| a\\|b | なし | 時期が出ない | 一番は餅巾着 |");
});
