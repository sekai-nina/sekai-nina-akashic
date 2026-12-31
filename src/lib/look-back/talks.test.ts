import { describe, expect, it } from "vitest";
import {
  calendarCells, DEFAULT_TALK_FILTER, matchesTalkDay, mdwLabel, openingDay, parseTalkFilter, parseTalkMarkKey, resumeTalkDay, talkListHref, talkMarkKey, talkMonths, talkQuery, talkReadHref,
  type TalkDayRow, type TalkFilter,
} from "./talks";

const T = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
const row = (day: string, over: Partial<TalkDayRow> = {}): TalkDayRow => ({ day, text: 2, image: 1, video: 0, audio: 0, clips: 0, clippedAt: null, readAt: null, position: 0, seenAt: null, done: {}, ...over });

describe("トークの日", () => {
  const rows = [
    row("2026-07-31", { readAt: T(1), seenAt: T(1) }),
    row("2026-08-01", { readAt: T(2), seenAt: T(2), clips: 1, clippedAt: T(2), done: { material: T(1) } }),
    row("2026-08-02", { audio: 1 }),
    row("2026-08-04"),
  ];
  const days = (f: Partial<TalkFilter>) => rows.filter((r) => matchesTalkDay(r, { ...DEFAULT_TALK_FILTER, ...f })).map((r) => r.day.slice(5)).join(" ");

  it("絞り込み。並びを決めた後に付いた印では消えない", () => {
    expect(days({})).toBe("07-31 08-01 08-02 08-04");
    expect(days({ state: "unread" })).toBe("08-02 08-04");
    expect(days({ state: "unread", at: Date.parse(T(1)) })).toBe("08-01 08-02 08-04");
    expect(days({ state: "noclip" })).toBe("07-31 08-02 08-04");
    expect(days({ state: "voice" })).toBe("08-02");
    expect(days({ state: "undone", viewpoint: "material" })).toBe("07-31 08-02 08-04");
    expect(days({ state: "done", viewpoint: "material" })).toBe("08-01");
  });

  it("月ごとの数", () => {
    expect(talkMonths(rows)).toEqual([
      { ym: "2026-07", text: 2, image: 1, video: 0, audio: 0, days: 1, read: 1 },
      { ym: "2026-08", text: 6, image: 3, video: 0, audio: 1, days: 3, read: 1 },
    ]);
  });

  it("続きは、途中ならその日、読み終えていれば次の日", () => {
    expect(resumeTalkDay(rows)?.day).toBe("2026-08-02");
    expect(resumeTalkDay([rows[0], { ...rows[1], position: 900 }, rows[2]])?.day).toBe("2026-08-01");
    // 月の終わりに 3 日まとめて付いた。届いた順が入れ替わっても、いちばん後の日の次
    const at = (ms: number) => ({ readAt: T(5), seenAt: new Date(Date.parse(T(5)) + ms).toISOString() });
    expect(resumeTalkDay([row("2026-08-29", at(40)), row("2026-08-30", at(0)), row("2026-08-31", at(20)), row("2026-09-01")])?.day).toBe("2026-09-01");
    expect(resumeTalkDay([row("2026-08-01")])).toBeNull();
    expect(resumeTalkDay([row("2026-08-01", { seenAt: T(1), readAt: T(1) })])).toBeNull();
  });

  it("月を開いたときの日", () => {
    const aug = rows.slice(1);
    expect(openingDay(aug, rows, "")).toBe("2026-08-02");
    expect(openingDay(aug, rows, "2026-08-04")).toBe("2026-08-04");
    expect(openingDay(aug, rows, "2026-08-03")).toBe("2026-08-02");
    expect(openingDay(rows.slice(0, 1), rows, "")).toBe("2026-07-31");
    expect(openingDay([], rows, "")).toBeNull();
  });
});

describe("URL と記録のキー", () => {
  it("ほかのメンバーの 1 日には、観点の絞り込みが無い", () => {
    expect(parseTalkFilter({ state: "undone", vp: "material" })).toMatchObject({ who: "nina", state: "undone" });
    expect(parseTalkFilter({ state: "undone" }).state).toBe("all");
    expect(parseTalkFilter({ who: "abc", state: "undone", vp: "material" }).state).toBe("all");
    expect(parseTalkFilter({ who: "a:b", state: "x", at: "-1" })).toEqual(DEFAULT_TALK_FILTER);
  });
  it("既定は書かない", () => {
    const f = parseTalkFilter({ who: "abc", state: "voice", at: "5" });
    expect(talkQuery(DEFAULT_TALK_FILTER)).toBe("");
    expect(talkListHref(f)).toBe("/look-back/talk?who=abc&state=voice");
    expect(talkReadHref("2026-08", talkQuery(f), "2026-08-02")).toBe("/look-back/talk/read?ym=2026-08&day=2026-08-02&who=abc&state=voice&at=5");
  });
  it("記録のキー", () => {
    expect(parseTalkMarkKey(talkMarkKey("nina", "2026-08-12"))).toEqual({ who: "nina", day: "2026-08-12" });
    for (const k of ["2026-08-12", ":2026-08-12", "nina:2026-02-30", "a b:2026-08-12"]) expect(parseTalkMarkKey(k)).toBeNull();
  });
  it("暦", () => {
    expect(mdwLabel("2026-08-12")).toBe("8月12日（水）");
    const cells = calendarCells("2026-08");
    expect([cells.indexOf("2026-08-01"), cells.length, cells.at(-1)]).toEqual([6, 37, "2026-08-31"]);
    expect(calendarCells("2028-02").at(-1)).toBe("2028-02-29");
  });
});
