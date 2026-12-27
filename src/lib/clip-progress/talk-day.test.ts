import { describe, expect, it } from "vitest";
import { isTalkDayKey, talkDaysBounds, talkSpeaker, talkThread } from "./talk-day";

describe("isTalkDayKey", () => {
  it("実在する日付だけを通す", () => {
    expect(isTalkDayKey("2026-11-05")).toBe(true);
    expect(isTalkDayKey("2026-02-30")).toBe(false);
    expect(isTalkDayKey("2026-11-5")).toBe(false);
  });
});

describe("talkDaysBounds", () => {
  it("JST の 0 時から最後の日の翌 0 時までを UTC で返す", () => {
    expect(talkDaysBounds(["2026-11-02", "2026-11-01"])).toEqual({
      start: new Date("2026-10-31T15:00:00.000Z"),
      end: new Date("2026-11-02T15:00:00.000Z"),
    });
  });

  it("形式の違うキーは無視し、残らなければ null", () => {
    expect(talkDaysBounds(["bad", "2026-11-01"])?.end).toEqual(new Date("2026-11-01T15:00:00.000Z"));
    expect(talkDaysBounds(["bad"])).toBeNull();
  });
});

describe("talkSpeaker", () => {
  it("タイトルから話し手を取る", () => {
    expect(talkSpeaker("大田美月トーク 2026.11.5 7:06")).toBe("大田美月");
    expect(talkSpeaker("別のタイトル")).toBeNull();
  });
});

describe("talkThread", () => {
  const ordered = [
    { assetId: "a", speaker: "A" }, { assetId: "n", speaker: "新奈" }, { assetId: "b", speaker: "A" },
    { assetId: "c", speaker: "A" }, { assetId: "m", speaker: "B" }, { assetId: "d", speaker: "A" },
  ];

  it("同じ話し手の前後だけを時刻順で返す", () => {
    const thread = talkThread(ordered, "c");
    expect(thread.before.map((m) => m.assetId)).toEqual(["a", "b"]);
    expect(thread.after.map((m) => m.assetId)).toEqual(["d"]);
  });

  it("見つからなければ空", () => {
    expect(talkThread(ordered, "x")).toEqual({ before: [], after: [] });
  });
});
