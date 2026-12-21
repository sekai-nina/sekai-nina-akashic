import { describe, expect, it } from "vitest";
import { redactTalkQuote } from "./quotes";

const base = { id: "i1", date: "2026-05-16", caption: "見出し", note: "メモ", excerpt: "今日からにぃ占いをはじめます" };

describe("redactTalkQuote", () => {
  it("トークは文を空にし、出典の種類と日付は残す", () => {
    const r = redactTalkQuote({ ...base, asset: { id: "a1", title: "坂井新奈トーク 2026.05.16", kind: "text", sourceType: "import", url: "https://x" } });
    expect(r).toEqual({ ...base, caption: "", note: "", excerpt: "", asset: { id: "a1", title: "", kind: "text", sourceType: "import", url: null } });
  });

  it("ブログ・外部リンクはそのまま", () => {
    const blog = { ...base, asset: { id: "a2", title: "ブログ", kind: "text", sourceType: "web", url: "https://b" } };
    expect(redactTalkQuote(blog)).toBe(blog);
    const link = { ...base, asset: null };
    expect(redactTalkQuote(link)).toBe(link);
  });
});
