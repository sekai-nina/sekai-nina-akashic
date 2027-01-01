import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ withClearance: vi.fn() }));
import { arrange } from "./watch-videos";

type Row = Parameters<typeof arrange>[0][number];
const row = (id: string, title: string, over: Partial<Row> = {}): Row => ({
  id, title, canonicalDate: new Date("2026-12-28T00:00:00Z"), createdAt: new Date("2026-12-29T00:00:00Z"), durationSec: 1500, storageKey: `drive-${id}`, playbackKey: null, thumbnailUrl: null, tags: null, sources: null, nina: true, ...over,
});
const yt = (id: string, publisher: string, metadata = {}) => [{ url: `https://www.youtube.com/watch?v=${id}`, publisher, metadata }];

describe("arrange", () => {
  it("まとまりの順・新しい順に並べ、日付の無いものは最後", () => {
    const got = arrange([
      row("tv1", "見本の番組", { tags: ["外番組"], canonicalDate: null }),
      row("h1", "日向坂で会いましょう【前】#1", { canonicalDate: new Date("2026-12-21T00:00:00Z") }),
      row("tv2", "見本の番組 2", { tags: ["外番組"], canonicalDate: new Date("2020-01-01T00:00:00Z") }),
      row("h2", "日向坂で会いましょう【後】#2"),
    ]);
    expect(got.map((v) => v.id)).toEqual(["h2", "h1", "tv2", "tv1"]);
    expect(got[0]).toMatchObject({ date: "2026-12-28", by: "drive", drive: "drive-h2", sec: 1500 });
  });

  it("公式の動画は YouTube で、非公開になったら手元の写しで再生する。写しも無ければ再生できない印", () => {
    const channel = { storageKey: null, durationSec: null };
    const got = arrange([
      row("a", "公開中", { ...channel, sources: yt("aaaaaaaaaaa", "日向坂ちゃんねる") }),
      row("b", "写しあり", { ...channel, sources: yt("bbbbbbbbbbb", "日向坂ちゃんねる", { youtubeGone: true }) }),
      row("c", "写しなし", { ...channel, sources: yt("ccccccccccc", "日向坂ちゃんねる", { youtubeGone: true }) }),
      row("copy", "bbbbbbbbbbb", { sources: yt("bbbbbbbbbbb", "YouTube"), durationSec: 90 }),
    ]);
    expect(got.map((v) => [v.id, v.by, v.drive, v.sec])).toEqual([
      ["a", "youtube", null, null],
      ["b", "drive", "drive-copy", 90],
      ["c", null, null, null],
    ]);
  });

  it("保存した版を流す印があれば、手元の写しで再生する。印の無いもの・写しの無いもの・非公開のものは今のまま", () => {
    const saved = { playSaved: true };
    const got = arrange([
      row("a", "印あり", { sources: yt("aaaaaaaaaaa", "日向坂46公式チャンネル", saved), durationSec: 427 }),
      row("b", "印なし", { sources: yt("bbbbbbbbbbb", "日向坂46公式チャンネル") }),
      row("c", "写しなし", { sources: yt("ccccccccccc", "日向坂46公式チャンネル", saved), storageKey: null }),
      row("d", "非公開", { sources: yt("ddddddddddd", "日向坂46公式チャンネル", { ...saved, youtubeGone: true }) }),
      row("e", "再生用コピー", { sources: yt("eeeeeeeeeee", "日向坂46公式チャンネル", saved), playbackKey: "k" }),
    ]);
    expect(got.map((v) => [v.id, v.by, v.saved, v.yt?.[0]])).toEqual([
      ["a", "drive", true, "a"],
      ["b", "youtube", undefined, "b"],
      ["c", "youtube", undefined, "c"],
      ["d", "drive", undefined, "d"],
      ["e", "file", true, "e"],
    ]);
  });

  it("同じ動画は 1 回だけ。インスタライブの別の録画は、日時の分かる方を残す", () => {
    const got = arrange([
      row("x1", "同じ", { sources: yt("aaaaaaaaaaa", "日向坂ちゃんねる") }),
      row("x2", "同じ動画", { sources: yt("aaaaaaaaaaa", "日向坂ちゃんねる") }),
      row("l1", "見本 Instagram Live", { durationSec: 1755.09, canonicalDate: new Date("2026-11-02T15:00:00Z") }),
      row("l2", "hinatazaka46 video 2026-11-03T06:07", { durationSec: 1755.06, canonicalDate: new Date("2026-11-03T06:07:59Z") }),
    ]);
    expect(got.map((v) => v.id)).toEqual(["x1", "l2"]);
    expect(got[0].same).toEqual(["x2"]);
    expect(got[1]).toMatchObject({ date: "2026-11-03", time: "15:07", same: ["l1"] });
  });

  it("長さが同じでも、別の日のインスタライブは両方並べる", () => {
    const live = (id: string, day: string) => row(id, `hinatazaka46 video ${day}T06:07`, { durationSec: 1800, canonicalDate: new Date(`${day}T06:07:00Z`) });
    expect(arrange([live("a", "2026-03-01"), live("b", "2026-09-10")]).map((v) => v.id)).toEqual(["b", "a"]);
  });

  it("日も題も同じものには番号を付ける", () => {
    expect(arrange(["1", "2"].map((id) => row(id, "見本の出演", { tags: ["外番組"] }))).map((v) => v.title)).toEqual(["見本の出演（2）", "見本の出演（1）"]);
  });

  it("ミニライブは 1 つのライブを 1 行にし、同じ日のミーグリの定点とは混ざらない", () => {
    const tags = ["ライブ"];
    const got = arrange(
      [
        row("fixed", "2026-11-08 18thシングル「見本」ミニライブ（定点）"),
        row("full", "18thシングル「見本」ミニライブ", { tags, canonicalDate: null, thumbnailUrl: "x" }),
        row("talk", "2026-11-15 18thシングル「見本」ミニライブ・メンバー解説付き配信"),
        row("meet", "teiten_20261108"),
        row("next", "2026-12-24 19thシングル ミニライブ（定点）"),
      ],
      [{ id: "l18", name: "18thシングル「見本」ミニライブ", date: "2026-11-01" }]
    );
    expect(got.map((v) => [v.id, v.group, v.title, v.date, v.cut, v.live, v.others?.map((o) => [o.id, o.cut, o.date, o.live])])).toEqual([
      ["meet", "teiten", "2026年11月8日 ミーグリの定点", "2026-11-08", "全体", undefined, undefined],
      ["next", "minilive", "19枚目シングルのミニライブ", "2026-12-24", "定点カメラ", undefined, undefined],
      ["full", "minilive", "18thシングル「見本」ミニライブ", "2026-11-01", "ふつうの映像", "l18", [["fixed", "定点カメラ", "2026-11-08", "l18"], ["talk", "解説付き", "2026-11-15", "l18"]]],
    ]);
  });

  it("置き場所の無いもの (手元にも YouTube にも無い) は並べない", () => {
    expect(arrange([row("n", "見本", { tags: ["外番組"], storageKey: null })])).toEqual([]);
  });
});
