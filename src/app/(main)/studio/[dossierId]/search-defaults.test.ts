import { describe, expect, it } from "vitest";
import { outingSearchDefaults } from "./search-defaults";

const NINA = "nina";
const p = (id: string, name = id) => ({ id, name });

describe("outingSearchDefaults", () => {
  it("素材の日付の幅を前 3 日・後ろ 7 日広げ、坂井新奈以外の人物を多い順に出す", () => {
    const r = outingSearchDefaults(
      [
        { date: "2026-11-02", people: [p(NINA), p("a", "高井俐香")] },
        { date: "2026-11-05", people: [p("a", "高井俐香"), p("b", "鶴崎仁香"), p("a", "高井俐香")] },
        { date: null, people: [p("b", "鶴崎仁香"), p("c", "松尾桜")] },
      ],
      NINA
    );
    expect(r).toEqual({
      dateFrom: "2026-10-30",
      dateTo: "2026-11-12",
      people: [p("a", "高井俐香"), p("b", "鶴崎仁香"), p("c", "松尾桜")],
    });
  });

  it("何か月も後の素材 (振り返りのトークなど) で期間を延ばさない", () => {
    const r = outingSearchDefaults(
      [
        { date: "2025-12-31", people: [] },
        { date: "2026-01-02", people: [] },
        { date: "2026-01-04", people: [] },
        { date: "2026-09-01", people: [] },
      ],
      NINA
    );
    expect(r).toMatchObject({ dateFrom: "2025-12-28", dateTo: "2026-01-11" });
  });

  it("日付も人物も無ければ null。日付だけ・人物だけでもよい", () => {
    expect(outingSearchDefaults([{ date: null, people: [p(NINA)] }], NINA)).toBeNull();
    expect(outingSearchDefaults([{ date: "2026-01-01", people: [] }], NINA)).toEqual({ dateFrom: "2025-12-29", dateTo: "2026-01-08", people: [] });
  });
});
