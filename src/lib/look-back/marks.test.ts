import { expect, test } from "vitest";
import { matchesMark, parseMarkFilter, putMarkFilter, stateChoices, type Marked, type MarkFilter } from "./marks";

const T = Date.parse("2027-01-01T00:00:00Z");
const row = (more: Partial<Marked> = {}): Marked => ({ clips: 0, clippedAt: null, readAt: null, done: {}, ...more });
const f = (state: MarkFilter["state"], at = 0): MarkFilter => ({ state, viewpoint: "v", at });

test("並びを決めた後に付いた印では、並びから消えない", () => {
  const late = row({ clips: 1, clippedAt: "2027-01-01T00:01:00Z", readAt: "2027-01-01T00:01:00Z", done: { v: "2027-01-01T00:01:00Z" } });
  for (const state of ["unread", "noclip", "undone"] as const) {
    expect(matchesMark(late, f(state, T))).toBe(true);
    expect(matchesMark(late, f(state))).toBe(false);
    expect(matchesMark(row(), f(state))).toBe(true);
  }
  expect(matchesMark(late, f("done", T))).toBe(true);
  expect(matchesMark(row(), f("done"))).toBe(false);
});

test("URL と行き来できる。観点の無い「まだ」は全部にする", () => {
  const round = (x: MarkFilter) => {
    const p = new URLSearchParams();
    putMarkFilter(p, x);
    return parseMarkFilter(Object.fromEntries(p));
  };
  expect(round(f("undone", T))).toEqual(f("undone", T));
  expect(round(f("unread"))).toEqual({ state: "unread", viewpoint: "", at: 0 });
  expect(parseMarkFilter({ state: "undone" }).state).toBe("all");
  expect(parseMarkFilter({ state: "x", at: "-1", vp: "<" })).toEqual({ state: "all", viewpoint: "", at: 0 });
});

test("「まだ / 済み」は観点を選んでいるときだけ", () => {
  const labels = { all: "全部", unread: "まだ見ていない", noclip: "クリップがまだ無い" };
  expect(stateChoices(labels, null).map((c) => c.value)).toEqual(["all", "unread", "noclip"]);
  expect(stateChoices(labels, "名言").at(-1)).toEqual({ value: "done", label: "「名言」は済み" });
});
