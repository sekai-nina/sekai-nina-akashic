import { describe, expect, it } from "vitest";
import { earliestManual, normalizeManualUrl } from "./manual";

const d = (s: string) => new Date(`${s}T00:00:00+09:00`);

describe("earliestManual", () => {
  const rows = [
    { id: "blog", manual: false, at: d("2025-01-01") },
    { id: "m-late", manual: true, at: d("2025-06-01") },
    { id: "m-early", manual: true, at: d("2024-03-01") },
    { id: "m-nodate", manual: true, at: null },
  ];
  it("数えた最初より前の、手で足した使用例のうちいちばん古いもの", () => {
    expect(earliestManual(d("2025-01-01"), rows)?.id).toBe("m-early");
  });
  it("数えた最初より後ろしか無ければ null (数えた日のまま)", () => {
    expect(earliestManual(d("2024-01-01"), rows)).toBeNull();
  });
  it("数えた記録が無い (0 回) なら、日付のある手の使用例のいちばん古いもの", () => {
    expect(earliestManual(null, rows)?.id).toBe("m-early");
  });
  it("手で足した使用例が無ければ null", () => {
    expect(earliestManual(null, [{ manual: false, at: d("2020-01-01") }])).toBeNull();
  });
});

describe("normalizeManualUrl", () => {
  it("YouTube は時刻を外した watch の URL にする", () => {
    expect(normalizeManualUrl("https://youtu.be/abcdefghijk?t=120", "video")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
    expect(normalizeManualUrl("https://www.youtube.com/watch?v=abcdefghijk&t=754s", "video")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
  });
  it("空は null", () => {
    expect(normalizeManualUrl("  ", "other")).toBeNull();
    expect(normalizeManualUrl(null, "video")).toBeNull();
  });
  it("http(s) 以外は弾く", () => {
    expect(() => normalizeManualUrl("javascript:alert(1)", "other")).toThrow();
    expect(() => normalizeManualUrl("not a url", "other")).toThrow();
  });
  it("その他の URL はそのまま", () => {
    expect(normalizeManualUrl("https://example.com/a?t=3#x", "other")).toBe("https://example.com/a?t=3#x");
  });
});
