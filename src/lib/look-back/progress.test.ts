import { describe, expect, it } from "vitest";
import { progressRow } from "./progress";

const items = [
  { key: "a", clipped: true },
  { key: "b", clipped: true },
  { key: "c", clipped: false },
];
const row = (done: [string, string[]][]) =>
  progressRow({ key: "blog", name: "ブログ", unit: "本", href: "/x" }, items, new Map(done.map(([k, v]) => [k, new Set(v)])), ["m", "n"], (i, v) => `${i.key}?${v}`);

describe("どこまで済んだか", () => {
  it("済み・クリップだけある・残りの 1 件目を、観点ごとに数える", () => {
    expect(row([["a", ["m"]], ["c", ["m", "n"]], ["ほかの素材", ["m"]]])).toMatchObject({
      total: 3, clipped: 2, done: { m: 2, n: 1 }, light: { m: 1, n: 2 }, next: { m: "b?m", n: "a?n" },
    });
  });
  it("0 件の観点は入れず、全部済んだら次も無い", () => {
    const r = row([["a", ["m"]], ["b", ["m"]], ["c", ["m"]]]);
    expect(r.done).toEqual({ m: 3 });
    expect(r.next).toEqual({ n: "a?n" });
  });
});
