import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { pageId, readReply, safePageUrl } from "./web-search";

vi.mock("@/lib/db", () => ({}));

const usage = (n: number) => ({ input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: n } }) as Anthropic.Usage;
const result = (url: string, title: string) => ({ type: "web_search_result", url, title, page_age: "April 7, 2019", encrypted_content: "x" });
const cite = (url: string, cited_text = "ページの文") => ({ type: "web_search_result_location", url, title: "AI の付けた題", cited_text, encrypted_index: "x" });
const text = (t: string, ...citations: object[]) => ({ type: "text", text: t, citations });
const read = (n: number, ...content: object[]) => readReply(content as unknown as Anthropic.ContentBlock[], usage(n));

const A = "https://example.com/a";
const search = { type: "server_tool_use", id: "s", name: "web_search", input: { query: "番組 放送日" } };
const found = { type: "web_search_tool_result", tool_use_id: "s", content: [result(A, "番組  の\nページ"), result("javascript:alert(1)", "悪いページ"), result("https://example.com/unused", "使わないページ")] };

describe("検索係の返事を読む", () => {
  it("細かく分かれた文をつなぎ、出典のある文だけを、検索結果の題と URL で返す", () => {
    const r = read(1, search, found, text("調べます。"), text("放送日は"), text("2019 年 4 月 7 日", cite(A)), text("です"), text("。\nたぶん人気の番組です。"));
    expect(r.queries).toEqual(["番組 放送日"]);
    expect(r.findings).toEqual([{ text: "放送日は2019 年 4 月 7 日です。", sources: [pageId(A)] }]);
    expect(r.pages).toEqual([{ id: pageId(A), url: A, title: "番組 の ページ", date: "April 7, 2019", quotes: ["ページの文"] }]);
    expect(r.searches).toBe(1);
  });
  it("句点だけが出典の外に出ても、前の文に付ける", () => {
    expect(read(1, search, found, text("4 月です", cite(A)), text("。"), text("次は 5 月です。", cite(A))).findings.map((f) => f.text)).toEqual(["4 月です。", "次は 5 月です。"]);
  });
  it("結果に無い URL・http でない URL は出典にならない", () => {
    const r = read(1, search, found, text("うそです。", cite("https://evil.example/")), text("押して。", cite("javascript:alert(1)")));
    expect([r.findings, r.pages]).toEqual([[], []]);
  });
  it("0 件は「見つからなかった」、エラーと途中で切れた返事は「動かなかった」", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(read(1, search, { type: "web_search_tool_result", tool_use_id: "s", content: [] }, text("見つかりませんでした"))).toMatchObject({ pages: [], failed: false });
    expect(read(0, search, { type: "web_search_tool_result", tool_use_id: "s", content: { type: "web_search_tool_result_error", error_code: "unavailable" } })).toMatchObject({ findings: [], searches: 0, failed: true });
    expect(readReply([], usage(1), "max_tokens").failed).toBe(true);
  });
  it("押せる URL は http(s) だけ", () => {
    expect(["https://a.example/x", "http://a.example/", "javascript:alert(1)", "data:text/html,x", "https://user:pw@a.example/", "abc", `https://a.example/${"x".repeat(2_000)}`].map((u) => safePageUrl(u) !== null)).toEqual([true, true, false, false, false, false, false]);
  });
});
