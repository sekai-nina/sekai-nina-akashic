import { describe, expect, it } from "vitest";
import { formatTime, markExcerpt, parseTime, watchKindOf, youtubeId, youtubeTimeUrl } from "./watch";

describe("youtubeId", () => {
  it("いろいろな形の URL から ID を取る", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=XD0RAZz2BcE")).toBe("XD0RAZz2BcE");
    expect(youtubeId("https://youtu.be/XD0RAZz2BcE?t=10")).toBe("XD0RAZz2BcE");
    expect(youtubeId("https://www.youtube.com/shorts/XD0RAZz2BcE")).toBe("XD0RAZz2BcE");
    expect(youtubeId("https://m.youtube.com/watch?v=XD0RAZz2BcE&t=5s")).toBe("XD0RAZz2BcE");
    expect(youtubeId("https://www.youtube.com/live/XD0RAZz2BcE")).toBe("XD0RAZz2BcE");
  });
  it("YouTube でない・壊れた URL は null", () => {
    expect(youtubeId("https://example.com/watch?v=XD0RAZz2BcE")).toBeNull();
    expect(youtubeId("https://www.youtube.com/watch?v=short")).toBeNull();
    expect(youtubeId("not a url")).toBeNull();
    expect(youtubeId(null)).toBeNull();
  });
});

describe("時刻", () => {
  it("書式と読み取りが往復する", () => {
    expect(formatTime(754)).toBe("12:34");
    expect(formatTime(3723)).toBe("1:02:03");
    expect(formatTime(5.9)).toBe("0:05");
    expect(parseTime("12:34")).toBe(754);
    expect(parseTime("1:02:03")).toBe(3723);
    expect(parseTime("１２：３４".normalize("NFKC"))).toBe(754);
    expect(parseTime("754")).toBe(754);
    expect(parseTime("12:75")).toBeNull();
    expect(parseTime("abc")).toBeNull();
  });
  it("時刻付きの URL は秒で、0 秒なら付けない", () => {
    expect(youtubeTimeUrl("XD0RAZz2BcE", 754.7)).toBe("https://www.youtube.com/watch?v=XD0RAZz2BcE&t=754s");
    expect(youtubeTimeUrl("XD0RAZz2BcE", 0)).toBe("https://www.youtube.com/watch?v=XD0RAZz2BcE");
  });
  it("印の抜粋は時刻で始まる", () => {
    expect(markExcerpt(754, " ちいかわの話 ")).toBe("[12:34] ちいかわの話");
    expect(markExcerpt(754, "")).toBe("[12:34]");
  });
});

describe("watchKindOf", () => {
  it("YouTube の URL を先に見る", () => {
    expect(watchKindOf({ kind: "text", url: "https://youtu.be/XD0RAZz2BcE" })).toBe("youtube");
    expect(watchKindOf({ kind: "video", url: null })).toBe("file");
    expect(watchKindOf({ kind: "audio" })).toBe("file");
    expect(watchKindOf({ kind: "image", url: "https://example.com" })).toBeNull();
  });
});
