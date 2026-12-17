import { describe, expect, it } from "vitest";
import { judgeTransfer, previousJstDay, sumByRoute, transferQueryBody } from "./vercel-transfer";

const KEY = "vercel_function_invocation_fot_total_bytes_sum";

describe("previousJstDay", () => {
  it("JST の前の日の 0 時から 24 時", () => {
    // 2026-12-16 01:40 JST
    const d = previousJstDay(new Date("2026-12-15T16:40:00Z"));
    expect(d.label).toBe("2026-12-15");
    expect(d.start.toISOString()).toBe("2026-12-14T15:00:00.000Z");
    expect(d.end.toISOString()).toBe("2026-12-15T15:00:00.000Z");
  });

  it("UTC では同じ日でも JST の日付で切る", () => {
    // 2026-12-16 08:00 JST (UTC は 12-15 23:00)
    expect(previousJstDay(new Date("2026-12-15T23:00:00Z")).label).toBe("2026-12-15");
  });
});

describe("transferQueryBody", () => {
  it("JST の 1 日を 1 時間の区切りで頼む (日の区切りは UTC にそろえられてしまう)", () => {
    const d = previousJstDay(new Date("2026-12-16T16:40:00Z"));
    const body = transferQueryBody({ teamId: "team", projectId: "prj" }, d.start, d.end);
    expect(body.startTime).toBe("2026-12-15T15:00:00.000Z");
    expect(body.endTime).toBe("2026-12-16T15:00:00.000Z");
    expect(body.granularity).toEqual({ hours: 1 });
    expect(body.groupBy).toEqual(["route"]);
    expect(body.limit).toBe(200);
    expect(body.orderBy).toBe("vercel_function_invocation_fot_total_bytes_sum");
  });
});

describe("sumByRoute", () => {
  it("区切りをまたいだ行を足し、多い順に並べる。数でない値は捨てる", () => {
    const rows = sumByRoute([
      { route: "/a", [KEY]: 100 },
      { route: "/b", [KEY]: 300 },
      { route: "/a", [KEY]: 250 },
      { route: "/c", [KEY]: "x" },
      null,
      { [KEY]: 5 },
    ]);
    expect(rows).toEqual([
      { route: "/a", bytes: 350 },
      { route: "/b", bytes: 300 },
      { route: "(不明)", bytes: 5 },
    ]);
  });

  it("配列でなければ空", () => {
    expect(sumByRoute(undefined)).toEqual([]);
  });
});

describe("judgeTransfer", () => {
  it("上限を超えたら over で、多い経路 3 つを出す", () => {
    const r = judgeTransfer(
      [
        { route: "/api/v1/faces/assets/[id]/original", bytes: 2_460_000_000 },
        { route: "/api/v1/faces/references", bytes: 320_000_000 },
        { route: "/x", bytes: 5_000_000 },
        { route: "/y", bytes: 1 },
      ],
      "2026-12-15",
    );
    expect(r.over).toBe(true);
    expect(r.message).toBe(
      "2026-12-15 の転送 2.79 GB (上限 1.00 GB 超え): /api/v1/faces/assets/[id]/original 2.46 GB / /api/v1/faces/references 0.32 GB / /x 0.01 GB",
    );
  });

  it("上限以下は ok", () => {
    const r = judgeTransfer([{ route: "/a", bytes: 150_000_000 }], "2026-12-15");
    expect(r.over).toBe(false);
    expect(r.message).toBe("2026-12-15 の転送 0.15 GB: /a 0.15 GB");
  });

  it("データが無ければ 0 GB", () => {
    expect(judgeTransfer([], "2026-12-15")).toEqual({ over: false, total: 0, message: "2026-12-15 の転送 0.00 GB" });
  });
});
