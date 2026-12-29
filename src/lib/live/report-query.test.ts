import { describe, expect, it } from "vitest";
import { buildQuery } from "@/lib/twitter/x-search";
import {
  collectionPlan,
  describeReportSearch,
  isAutoReportSearch,
  liveReportSearch,
  MAX_ARCHIVE_QUERY,
  minLikesOf,
  REPORT_PERSON_WORDS,
  reportWindows,
  userExtraOf,
  withMinLikes,
  type StoredReportSearch,
} from "./report-query";
import { MAX_REPORT_TAG_LENGTH, MAX_REPORT_TAGS } from "./config";

const store = (tags: string[], extra = ""): StoredReportSearch => {
  const s = liveReportSearch(tags, extra);
  return { ...s, query: buildQuery(s.groups, s.groupOp, true, true, s.extra), excludeRetweets: true, langJa: true };
};
const old = (tags: string[]): StoredReportSearch => {
  const groups = tags.map((t) => ({ tags: ["坂井新奈", t], op: "and" as const }));
  return { groups, groupOp: "or", extra: "", query: groups.length ? buildQuery(groups, "or", true, true) : "", excludeRetweets: true, langJa: true };
};

describe("liveReportSearch", () => {
  it("(名前か呼び名) AND (タグのどれか)。OR はどれも括弧の中", () => {
    expect(store(["#ひなくり2026", "日向坂46_ひなくり2026", " "]).query).toBe(
      `(#ひなくり2026 OR #日向坂46_ひなくり2026) (#坂井新奈 OR ${REPORT_PERSON_WORDS.map((w) => `"${w}"`).join(" OR ")}) lang:ja -is:retweet`
    );
    expect(REPORT_PERSON_WORDS).toContain("にぃたん");
  });

  it("タグが無ければ #坂井新奈 だけ (名前だけ・呼び名だけは拾わない)", () => {
    expect(store([]).query).toBe("#坂井新奈 lang:ja -is:retweet");
  });

  it("人が足した追加条件は残り、組み直しても名前の条件が二重にならない", () => {
    const first = store(["タグ"], "-is:quote");
    expect(userExtraOf(first.extra)).toBe("-is:quote");
    expect(liveReportSearch(["別"], userExtraOf(first.extra)).extra).toBe(liveReportSearch(["別"], "-is:quote").extra);
  });

  it("タグが上限まで入っていても、X の長さの上限に収まる", () => {
    const tags = Array.from({ length: MAX_REPORT_TAGS }, (_, i) => `${i}`.padEnd(MAX_REPORT_TAG_LENGTH, "あ"));
    expect([...store(tags).query].length).toBeLessThan(MAX_ARCHIVE_QUERY);
  });
});

describe("いいね数の下限", () => {
  it("検索文に min_likes が 1 つだけ入り、名前とタグの条件は変わらない", () => {
    const s = store(["a"], withMinLikes("", 20));
    expect(s.query).toBe(store(["a"]).query.replace(" lang:ja", " min_likes:20 lang:ja"));
    expect(minLikesOf(s.extra)).toBe(20);
    expect(isAutoReportSearch(s, ["a"])).toBe(true);
    expect(collectionPlan({ ...s, startDate: null, endDate: null, live: { reportTags: ["a"], performances: [] } }).query).toBe(s.query);
  });

  it("差し替え・外すときに、ほかの追加条件は残る。空なら今までと同じ", () => {
    expect(withMinLikes("min_likes:5 -is:quote", 20)).toBe("-is:quote min_likes:20");
    expect(withMinLikes("-is:quote min_likes:20", null)).toBe("-is:quote");
    expect(minLikesOf("")).toBeNull();
    expect(store(["a"], withMinLikes("", null))).toEqual(store(["a"]));
    expect(describeReportSearch(["a"], 20)).toBe(`いいねが 20 以上で、${describeReportSearch(["a"])}`);
  });
});

describe("isAutoReportSearch", () => {
  it("自動で組んだ条件は、今の形も前の形も自動とみなす", () => {
    for (const tags of [[], ["a"], ["a", "b"]]) expect(isAutoReportSearch(store(tags), tags)).toBe(true);
    expect(isAutoReportSearch(old(["a", "b"]), ["a", "b"])).toBe(true);
    expect(isAutoReportSearch({ ...store([]), groups: [], query: "" }, [])).toBe(true);
  });

  it("呼び名の一覧が今と違う頃の条件も自動とみなす", () => {
    const s = store(["a"]);
    const extra = '(#坂井新奈 OR "坂井新奈")';
    expect(isAutoReportSearch({ ...s, extra, query: buildQuery(s.groups as never, "or", true, true, extra) }, ["a"])).toBe(true);
  });

  it("検索文だけの手直し・別の条件で作った収集は、手直しとみなす", () => {
    const query = "(坂井新奈 OR ((新奈 OR にーたん) (#六回目のひな誕祭 OR #六回目のひな誕祭_DAY1))) lang:ja -is:retweet";
    expect(isAutoReportSearch({ ...old(["六回目のひな誕祭", "六回目のひな誕祭_DAY1"]), query }, ["六回目のひな誕祭", "六回目のひな誕祭_DAY1"])).toBe(false);
    // 言葉だけで作った収集 (groups は空)。検索文だけを取り込んだものでも落ちない
    const words = { ...old([]), extra: "(新奈 OR にーたん) ひなフェス" };
    expect(isAutoReportSearch({ ...words, query: buildQuery([], "or", true, true, words.extra) }, [])).toBe(false);
    expect(isAutoReportSearch({ ...words, extra: "", query: "ひなフェス" }, [])).toBe(false);
    expect(isAutoReportSearch(old(["a"]), [])).toBe(false);
    expect(isAutoReportSearch(store(["a"]), ["b"])).toBe(false);
  });
});

describe("collectionPlan", () => {
  const dates = { startDate: "2026-11-01", endDate: "2026-12-06" };
  const live = (reportTags: string[]) => ({ reportTags, performances: [{ date: "2026-11-01" }, { date: "2026-12-05" }] });

  it("前の形で保存したライブも、今の条件・公演ごとの期間で集める", () => {
    expect(collectionPlan({ ...old(["a"]), ...dates, live: live(["a"]) })).toEqual({
      query: store(["a"]).query,
      periods: [
        { startDate: "2026-12-05", endDate: "2026-12-06" },
        { startDate: "2026-11-01", endDate: "2026-11-02" },
      ],
    });
  });

  it("手直しした条件はそのまま。ライブでない収集は、期間も保存したとおり", () => {
    expect(collectionPlan({ ...old(["a"]), query: "手直し", ...dates, live: live(["a"]) }).query).toBe("手直し");
    expect(collectionPlan({ ...old(["ミーグリ"]), ...dates, live: null })).toEqual({ query: old(["ミーグリ"]).query, periods: [dates] });
  });
});

describe("reportWindows", () => {
  it("公演ごとに当日〜翌日。続いた日はまとめ、新しい順に返す", () => {
    expect(reportWindows(["2026-12-24", "2026-11-21", "2026-11-22", "2026-11-23", "2026-12-22", "2026-12-23", "2026-12-22"])).toEqual([
      { startDate: "2026-12-22", endDate: "2026-12-25" },
      { startDate: "2026-11-21", endDate: "2026-11-24" },
    ]);
  });

  it("1 日だけの公演と、間が 1 日空いた公演", () => {
    expect(reportWindows(["2026-07-15"])).toEqual([{ startDate: "2026-07-15", endDate: "2026-07-16" }]);
    expect(reportWindows(["2026-07-15", "2026-07-17"])).toEqual([{ startDate: "2026-07-15", endDate: "2026-07-18" }]);
  });
});
