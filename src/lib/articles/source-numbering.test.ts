import { describe, expect, it } from "vitest";
import { nextFreeSourceNo, parseNumberedSources } from "./source-numbering";

describe("nextFreeSourceNo", () => {
  it("既存と予約の最大 + 1。番号の無い行は数えない", () => {
    expect(nextFreeSourceNo([1, null, null])).toBe(2);
    expect(nextFreeSourceNo([1, 3, 2])).toBe(4);
    expect(nextFreeSourceNo([])).toBe(1);
  });
});

describe("parseNumberedSources", () => {
  it("空なら空配列", () => {
    expect(parseNumberedSources(null)).toEqual([]);
    expect(parseNumberedSources("")).toEqual([]);
    expect(parseNumberedSources("[]")).toEqual([]);
  });

  it("正しい形を読む", () => {
    expect(parseNumberedSources('[{"id":"a","sourceNo":2},{"id":"b","sourceNo":3}]')).toEqual([
      { id: "a", sourceNo: 2 },
      { id: "b", sourceNo: 3 },
    ]);
  });

  it("壊れた形・番号や id の重複は null", () => {
    expect(parseNumberedSources("{")).toBeNull();
    expect(parseNumberedSources('{"id":"a"}')).toBeNull();
    expect(parseNumberedSources('[{"id":"a","sourceNo":0}]')).toBeNull();
    expect(parseNumberedSources('[{"id":"a","sourceNo":1.5}]')).toBeNull();
    expect(parseNumberedSources('[{"id":"","sourceNo":1}]')).toBeNull();
    expect(parseNumberedSources('[{"id":"a","sourceNo":2},{"id":"b","sourceNo":2}]')).toBeNull();
    expect(parseNumberedSources('[{"id":"a","sourceNo":2},{"id":"a","sourceNo":3}]')).toBeNull();
  });
});
