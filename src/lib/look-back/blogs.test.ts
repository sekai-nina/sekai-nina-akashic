import { describe, expect, it } from "vitest";
import { arrange, countDone, DEFAULT_FILTER, filterLabel, filterQuery, monthsOf, parseFilter, readHref, type BlogFilter, type BlogRow } from "./blogs";

const row = (id: string, over: Partial<BlogRow> = {}): BlogRow => ({
  id, title: id, by: "見本", date: `2026-0${id}-01`, clips: 0, clippedAt: null, quoted: false, readAt: null, position: 0, done: {}, ...over,
});
const T = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
const ids = (rows: BlogRow[], f: Partial<BlogFilter>) => arrange(rows, { ...DEFAULT_FILTER, ...f }).map((r) => r.id).join("");

describe("ブログの並び", () => {
  const rows = [
    row("3", { readAt: T(3) }),
    row("1", { clips: 2, clippedAt: T(2), done: { meigen: T(2) } }),
    row("2", { readAt: T(1), done: { meigen: T(6), material: T(1) } }),
    row("4"),
  ];

  it("古い順・新しい順・前に読んだのが古い順", () => {
    expect(ids(rows, {})).toBe("1234");
    expect(ids(rows, { order: "new" })).toBe("4321");
    // まだ読んでいないものは最後
    expect(ids(rows, { order: "stale" })).toBe("2314");
  });

  it("まだ読んでいない・クリップがまだ無い・観点ごとのまだ / 済み", () => {
    expect(ids(rows, { state: "unread" })).toBe("14");
    expect(ids(rows, { state: "noclip" })).toBe("234");
    expect(ids(rows, { state: "undone", viewpoint: "meigen" })).toBe("34");
    expect(ids(rows, { state: "done", viewpoint: "meigen" })).toBe("12");
    expect(ids(rows, { state: "undone", viewpoint: "material" })).toBe("134");
    expect(countDone(rows, "meigen")).toBe(2);
  });

  it("並びを決めた後に付いた印では、並びから消えない", () => {
    const at = Date.parse(T(2));
    expect(ids(rows, { state: "unread", at })).toBe("134"); // 3 は後で読んだ
    expect(ids(rows, { state: "undone", viewpoint: "meigen", at })).toBe("234"); // 2 は後で付けた
    expect(ids(rows, { state: "noclip", at: Date.parse(T(1)) })).toBe("1234");
    // 後で読んだものは、読んだ順で先頭に
    expect(ids(rows, { order: "stale", at })).toBe("3214");
  });

  it("年と月で絞る", () => {
    expect(ids(rows, { ym: "2026-02" })).toBe("2");
    expect(ids(rows, { ym: "2025" })).toBe("");
    expect(monthsOf([row("1"), row("2"), row("9", { date: "2025-09-03" }), row("8", { date: null })])).toEqual([
      { year: "2026", months: ["2026-02", "2026-01"] },
      { year: "2025", months: ["2025-09"] },
    ]);
  });
});

describe("絞り込みの query", () => {
  it("往復して同じになる", () => {
    const f: BlogFilter = { who: "mention", state: "undone", order: "stale", ym: "2026-03", viewpoint: "meigen", at: 1_700_000_000_000 };
    expect(parseFilter(Object.fromEntries(new URLSearchParams(filterQuery(f))))).toEqual(f);
    expect(filterQuery(DEFAULT_FILTER)).toBe("");
    expect(readHref("a1", filterQuery({ ...DEFAULT_FILTER, state: "unread" }))).toBe("/look-back/blog/read?id=a1&state=unread");
  });

  it("おかしな値は既定に戻す", () => {
    expect(parseFilter({ who: "a b", state: "x", order: ["old", "new"], ym: "2026-3", at: "-1" })).toEqual(DEFAULT_FILTER);
    // 観点が無ければ「まだ / 済み」は決められない
    expect(parseFilter({ state: "undone" }).state).toBe("all");
  });

  it("名前", () => {
    expect(filterLabel({ ...DEFAULT_FILTER, state: "undone", ym: "2026-03", viewpoint: "x" }, "坂井新奈", "名言")).toBe("坂井新奈・「名言」はまだ・2026年3月・古い順");
  });
});
