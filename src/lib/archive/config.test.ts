import { describe, expect, it } from "vitest";
import { archiveRange, jstDay, jstMidnight, type ArchiveVolume } from "./config";

const vol: ArchiveVolume = { year: 2026, from: "2026-03-14", to: "2027-03-13", dossiers: { timeline: "t", quotes: "q", firsts: "f" } };

describe("archiveRange", () => {
  it("締めを省くと 3/14 0:00 JST から翌年 3/14 0:00 JST まで", () => {
    const r = archiveRange(vol);
    expect(r.start.toISOString()).toBe("2026-03-13T15:00:00.000Z");
    expect(r.end.toISOString()).toBe("2027-03-13T15:00:00.000Z");
    expect(r.startDay).toBe("2026-03-14");
    expect(r.endDay).toBe("2027-03-13");
  });

  it("3/13 23:45 JST の締めはその時刻で切り、日付は 3/13 まで", () => {
    const r = archiveRange(vol, new Date("2027-03-13T23:45:00+09:00"));
    expect(r.end.toISOString()).toBe("2027-03-13T14:45:00.000Z");
    expect(r.endDay).toBe("2027-03-13");
  });

  it("期間の途中の締めは、その日 (JST) までの日付になる", () => {
    const r = archiveRange(vol, new Date("2026-12-22T05:00:00+09:00"));
    expect(r.endDay).toBe("2026-12-22");
  });

  it("期間より後の締めは期間の終わりに寄せる", () => {
    const r = archiveRange(vol, new Date("2027-06-01T00:00:00+09:00"));
    expect(r.end.toISOString()).toBe("2027-03-13T15:00:00.000Z");
  });

  it("期間より前の締めは空の範囲 (日付の範囲も空)", () => {
    const r = archiveRange(vol, new Date("2026-01-01T00:00:00+09:00"));
    expect(r.end.getTime()).toBe(r.start.getTime());
    expect(r.endDay < r.startDay).toBe(true);
  });
});

describe("jstDay / jstMidnight", () => {
  it("UTC の 15:00 以降は JST の翌日", () => {
    expect(jstDay(new Date("2026-03-13T14:59:59Z"))).toBe("2026-03-13");
    expect(jstDay(new Date("2026-03-13T15:00:00Z"))).toBe("2026-03-14");
  });

  it("日付だけの値 (UTC の 0 時) はその日のまま", () => {
    expect(jstDay(new Date("2026-06-28T00:00:00Z"))).toBe("2026-06-28");
  });

  it("jstMidnight は JST の 0 時", () => {
    expect(jstMidnight("2026-03-14").toISOString()).toBe("2026-03-13T15:00:00.000Z");
  });
});
