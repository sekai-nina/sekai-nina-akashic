import { describe, expect, it } from "vitest";
import { captionContext, captionLineAt, captionText, parseJson3, readSegments, searchSegments, segmentAt } from "./captions";

describe("parseJson3", () => {
  it("自動字幕の改行イベントを捨て、重なる終わりを次の行で切る", () => {
    const rows = parseJson3({
      events: [
        { tStartMs: 0, dDurationMs: 2043678, id: 1 },
        { tStartMs: 280, dDurationMs: 3000, segs: [{ utf8: "これは何ですか?" }] },
        { tStartMs: 3909, aAppend: 1, segs: [{ utf8: "\n" }] },
        { tStartMs: 3919, dDurationMs: 4321, segs: [{ utf8: "お" }, { utf8: "お。" }] },
        { tStartMs: 5240, dDurationMs: 3000, segs: [{ utf8: "えい\nえ。" }] },
      ],
    });
    expect(rows).toEqual([
      { s: 0.28, e: 3.28, t: "これは何ですか?" },
      { s: 3.92, e: 5.24, t: "おお。" },
      { s: 5.24, e: 8.24, t: "えい え。" },
    ]);
    expect(captionText(rows)).toBe("これは何ですか?\nおお。\nえい え。");
  });

  it("形が違えば空", () => {
    expect(parseJson3(null)).toEqual([]);
    expect(parseJson3({ events: "x" })).toEqual([]);
  });
});

describe("readSegments / searchSegments / segmentAt", () => {
  const rows = readSegments([{ s: 1, e: 2, t: "ちいかわ のぬいぐるみ" }, { s: 5, e: 6, t: "ハチワレ" }, { bad: 1 }]);
  it("形の違う行を捨てる", () => expect(rows).toHaveLength(2));
  it("空白・全角半角を無視して探す", () => {
    expect(searchSegments(rows, "ちいかわの")).toEqual([0]);
    expect(searchSegments(rows, "ﾊﾁﾜﾚ")).toEqual([1]);
    expect(searchSegments(rows, " ")).toEqual([0, 1]);
  });
  it("時刻の行", () => {
    expect(segmentAt(rows, 0.5)).toBe(-1);
    expect(segmentAt(rows, 3)).toBe(0);
    expect(segmentAt(rows, 5)).toBe(1);
  });
});

describe("captionLineAt / captionContext", () => {
  const rows = [
    { s: 10, e: 12, t: "a" },
    { s: 20, e: 22, t: "b" },
    { s: 40, e: 41, t: "c" },
  ];
  it("時刻の行", () => {
    expect(captionLineAt(rows, 5)).toBe("a");
    expect(captionLineAt(rows, 21)).toBe("b");
    expect(captionLineAt(rows, 19.6)).toBe("b");
    // 行の始まりが 20.8 秒でも、切り捨てた 20 秒のメモはその行
    expect(captionLineAt([{ s: 10, e: 20.8, t: "a" }, { s: 20.8, e: 23, t: "b" }], 20)).toBe("b");
    expect(captionLineAt([], 1)).toBe("");
  });
  it("前後 15 秒", () => {
    expect(captionContext(rows, 25).map((r) => r.t)).toEqual(["a", "b", "c"]);
    expect(captionContext(rows, 25, 5, 5).map((r) => r.t)).toEqual(["b"]);
  });
});
