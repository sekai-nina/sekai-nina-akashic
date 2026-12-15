import { describe, expect, it } from "vitest";
import {
  TWEET_INTERVAL_MS,
  TWEET_MAX_WEIGHT,
  canPostNow,
  composeTweetText,
  siteCheckUrls,
  tweetWeight,
  validateTweetText,
} from "./compose";

describe("tweetWeight", () => {
  it("日本語は 2、ASCII は 1、URL は 23 と数える", () => {
    expect(tweetWeight("abc")).toBe(3);
    expect(tweetWeight("言葉")).toBe(4);
    expect(tweetWeight("https://sekai-nina.com/articles/abcdefg")).toBe(23);
    expect(tweetWeight("見て https://example.com/very/long/path?q=1")).toBe(4 + 1 + 23);
    // URL の直後の日本語は URL に含めない
    expect(tweetWeight("https://example.com/aです")).toBe(23 + 4);
  });
});

describe("composeTweetText", () => {
  it("種類・追加したこと・タイトル・URL を入れる", () => {
    expect(composeTweetText({ shortId: "abcdefg", title: "呼ばれ方", type: "quote" })).toBe(
      "【言葉】記事を追加しました\n「呼ばれ方」\nhttps://sekai-nina.com/articles/abcdefg",
    );
  });

  it("type もタイトルも無ければ省く", () => {
    expect(composeTweetText({ shortId: "abcdefg", title: " ", type: null })).toBe(
      "記事を追加しました\nhttps://sekai-nina.com/articles/abcdefg",
    );
  });

  it("長いタイトルは上限に収まるよう「…」で切る", () => {
    const text = composeTweetText({ shortId: "abcdefg", title: "あ".repeat(200), type: "event" });
    expect(tweetWeight(text)).toBeLessThanOrEqual(TWEET_MAX_WEIGHT);
    expect(text).toContain("…」\nhttps://sekai-nina.com/articles/abcdefg");
  });
});

describe("validateTweetText", () => {
  it("空と長すぎを弾く", () => {
    expect(validateTweetText("  ")).not.toBeNull();
    expect(validateTweetText("あ".repeat(141))).not.toBeNull();
    expect(validateTweetText("あ".repeat(140))).toBeNull();
  });
});

describe("canPostNow", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  it("前の投稿が無ければすぐ出せる", () => {
    expect(canPostNow(null, now)).toBe(true);
  });
  it("前の投稿から 3 時間たつまでは出さない", () => {
    expect(canPostNow(new Date(now.getTime() - TWEET_INTERVAL_MS + 60_000), now)).toBe(false);
    expect(canPostNow(new Date(now.getTime() - TWEET_INTERVAL_MS), now)).toBe(true);
  });
});

describe("siteCheckUrls", () => {
  it("本番ドメインと pages.dev の正規の URL に、キャッシュよけのクエリを付ける", () => {
    expect(siteCheckUrls("abcdefg", "1")).toEqual([
      "https://sekai-nina.com/articles/abcdefg/?check=1",
      "https://sekai-nina-site.pages.dev/articles/abcdefg/?check=1",
    ]);
  });
});
