import { describe, expect, test } from "vitest";
import { byTime, parseTypedTime, rangeProblem, rangeText, type MediaClipView } from "./media-time";

describe("parseTypedTime", () => {
  test.each([
    ["1234", 754], ["840", 520], ["10234", 3754], ["100234", 36154], ["45", 45], ["5", 5], ["0", 0],
    ["12:34", 754], ["１２：３４", 754], ["1:02:34", 3754], [" 8:40 ", 520],
  ])("%s", (text, sec) => expect(parseTypedTime(text)).toBe(sec));
  test.each(["", "abc", "1299", "12:60", "1234567", "-5", "250000"])("%s は読めない", (text) => expect(parseTypedTime(text)).toBeNull());
});

test("rangeText", () => {
  expect(rangeText({ start: null, end: null })).toBe("");
  expect(rangeText({ start: 520, end: null })).toBe("8:40");
  expect(rangeText({ start: 520, end: 550 })).toBe("8:40〜9:10");
});

test("rangeProblem", () => {
  expect(rangeProblem({ start: null, end: null }, 100)).toBeNull();
  expect(rangeProblem({ start: null, end: 5 }, 100)).toMatch(/始まり/);
  expect(rangeProblem({ start: 5, end: 5 }, 100)).toMatch(/終わり/);
  expect(rangeProblem({ start: 1.5, end: null }, 100)).toMatch(/12:34/);
  expect(rangeProblem({ start: 104, end: null }, 100)).toBeNull();
  expect(rangeProblem({ start: 120, end: null }, 100)).toMatch(/1:40/);
  expect(rangeProblem({ start: 90, end: 120 }, 100)).toMatch(/超えて/);
  expect(rangeProblem({ start: 9000, end: null }, null)).toBeNull();
});

test("時刻の無いクリップは最後", () => {
  const clip = (id: string, start: number | null, at = "2027"): MediaClipView => ({ id, start, end: null, note: "", text: "", at, editable: true });
  expect([clip("a", null, "2"), clip("b", 30), clip("c", 5), clip("d", null, "1")].sort(byTime).map((c) => c.id)).toEqual(["c", "b", "d", "a"]);
});
