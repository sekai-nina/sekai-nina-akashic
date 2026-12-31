import { describe, expect, it } from "vitest";
import type { LiveSongClipView } from "./song-clips";
import { clock, clipsOfShow, countText, daysText, nextTake, pickTake, rowOfTake, showName, venueText, watchGroups, watchHref, watchRows, type WatchPerformance } from "./watch";

const song = (title: string, over = {}) => ({ title, section: "", participated: true, center: false, ...over });
const show = (date: string, setlist: WatchPerformance["setlist"], label = ""): WatchPerformance => ({ date, label, venue: "", setlist });
const clip = (date: string, position: number, title: string) => ({ id: `${date}-${position}`, date, label: "", position, title }) as LiveSongClipView;
const two = [
  show("2026-11-03", [song("曲A"), song("曲B"), song("曲C"), song("曲E", { section: "アンコール" })]),
  show("2026-11-04", [song("曲A"), song("曲D"), song("曲C", { participated: false }), song("曲E", { section: "アンコール" })]),
];
const outfit = (id: string, no: number) => ({ id, no, name: id, imageUrl: null });

describe("ライブを曲ごとに見返す画面の並べ方", () => {
  it("2 公演を 1 本にまとめ、片方だけの曲は順番の合う所に入れる", () => {
    const rows = watchRows(two, [0, 1], [], [clip("2026-11-03", 1, "曲B"), clip("2026-11-04", 0, "曲A")]);
    expect(rows.map((r) => [r.title, r.takes.map((t) => `${t.show}:${t.no}${t.clip ? "*" : ""}`).join()])).toEqual([
      ["曲A", "0:1,1:1*"], ["曲B", "0:2*"], ["曲D", "1:2"], ["曲C", "0:3,1:3"], ["曲E", "0:4,1:4"],
    ]);
    expect(rows[3].takes.map((t) => t.participated)).toEqual([true, false]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(5);
  });

  it("会場は、何か所も回ったら初日の会場に「ほか」", () => {
    expect([venueText(["", ""]), venueText(["A", "A"]), venueText(["", "A", "B", "A"])]).toEqual(["", "A", "A ほか"]);
  });

  it("一覧の日付は、年をまたぐときだけ年を書く", () => {
    expect([daysText([]), daysText(["2026-07-15"]), daysText(["2026-07-15", "2026-07-16"]), daysText(["2025-06-02", "2026-02-09"])]).toEqual(["公演未設定", "7/15", "7/15〜7/16", "6/2〜2026/2/9"]);
  });

  it("セトリが空・公演が無いライブでも落ちない", () => {
    expect(watchRows([show("2026-11-03", [])], [0], [], [])).toEqual([]);
    expect(watchRows([], [], [], [])).toEqual([]);
    expect(watchGroups([], [])).toEqual([]);
    expect(countText([], [])).toBe("");
  });

  it("続けて同じ衣装の曲をまとめ、アンコールは日で衣装が違っても 1 つ。出ていない曲には衣装を付けない", () => {
    const worn = [
      { outfitId: "o1", date: "2026-11-03", label: "", title: "曲A" }, { outfitId: "o1", date: "2026-11-04", label: "", title: "曲A" },
      { outfitId: "o1", date: "2026-11-03", label: "", title: "曲B" }, { outfitId: "o2", date: "2026-11-04", label: "", title: "曲C" },
      { outfitId: "t1", date: "2026-11-03", label: "", title: "曲E" }, { outfitId: "t2", date: "2026-11-04", label: "", title: "曲E" },
    ];
    const rows = watchRows(two, [0, 1], worn, []);
    const groups = watchGroups(rows, [outfit("o1", 1), outfit("o2", 2), outfit("t1", 3), outfit("t2", 4)]);
    expect(groups.map((g) => [g.section, g.outfits.map((o) => `${o.outfit.id}@${o.shows}`), g.rows])).toEqual([
      ["", ["o1@0,1"], [0, 1]], ["", [], [2, 3]], ["アンコール", ["t1@0", "t2@1"], [4]],
    ]);
  });

  it("公演の名前と数の文", () => {
    const day = [show("2026-11-03", [song("曲A")], "昼公演"), show("2026-11-03", [song("曲A")], "夜公演"), show("2026-11-04", [], "追加公演")];
    expect([0, 1, 2].map((i) => showName(day, i))).toEqual(["11/3 昼公演", "11/3 夜公演", "11/4"]);
    expect(countText(day, [0, 1])).toBe("どちらも全1曲");
    expect(countText(day, [1, 2])).toBe("全1曲");
    expect(countText(two, [0, 1])).toBe("11/3は全4曲、11/4は4曲のうち3曲");
    expect(countText(two, [1])).toBe("4曲のうち3曲");
    expect([watchHref("x"), watchHref("x", { date: "2026-11-03", label: "", no: 2 }), watchHref("x", { date: "2026-11-03", label: "昼公演", no: 1 })]).toEqual([
      "/lives/x/watch", "/lives/x/watch#d=2026-11-03&n=2", "/lives/x/watch#d=2026-11-03&l=%E6%98%BC%E5%85%AC%E6%BC%94&n=1",
    ]);
    expect([clock(65.9), clock(-12), clock(0)]).toEqual(["1:05", "−0:12", "0:00"]);
  });

  it("選んでいる日の動画を選び、その日に無ければもう片方。出た曲だけなら、出た日の動画を選ぶ", () => {
    const url = (c: LiveSongClipView) => ({ ...c, url: "x" });
    const clips = [clip("2026-11-03", 0, "曲A"), clip("2026-11-03", 1, "曲B"), clip("2026-11-03", 2, "曲C"), clip("2026-11-04", 0, "曲A"), clip("2026-11-04", 2, "曲C")].map(url);
    const rows = watchRows(two, [0, 1], [], clips);
    const id = (t?: { show: number; no: number }) => (t ? `${t.show}:${t.no}` : "");
    expect([0, 1].map((day) => rows.map((r) => id(pickTake(r, day))))).toEqual([["0:1", "0:2", "", "0:3", ""], ["1:1", "0:2", "", "1:3", ""]]);
    // 曲C に出たのは 11/3 だけ。11/4 を見ていても飛ばさない
    expect(id(nextTake(rows, 1, 1, 1, true))).toBe("0:3");
    expect(id(nextTake(rows, 3, 1, 1, false))).toBe("");
    expect(id(nextTake(rows, 3, -1, 1, false))).toBe("0:2");
    expect([rowOfTake(rows, { show: 1, no: 3 }), rowOfTake(rows, null)]).toEqual([3, -1]);
    // URL の付かない動画 (置き場の設定が無い) は、無いのと同じ
    expect(pickTake(watchRows(two, [0], [], [clip("2026-11-03", 0, "曲A")])[0], 0)).toBeUndefined();
  });

  it("セトリに曲を足しても、公演の呼び分けを変えても、動画は曲名で付いていく", () => {
    const now = [show("2026-11-03", [song("足した曲"), song("曲A"), song("曲B")], "昼公演")];
    expect(clipsOfShow(now, 0, [clip("2026-11-03", 0, "曲A"), clip("2026-11-03", 1, "曲B")]).map((c) => c?.title)).toEqual([undefined, "曲A", "曲B"]);
  });
});
