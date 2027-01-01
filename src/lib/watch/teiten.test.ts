import { describe, expect, it } from "vitest";
import { placeVideo } from "./groups";
import { NO_VIDEO_MARK, rowMark } from "./marks";
import { teitenMarkKey, teitenOf } from "./teiten";
import { findVideo, metaText, type WatchVideo } from "./video";

const jst = (d: string) => new Date(`${d}T00:00:00+09:00`);

describe("定点の題", () => {
  it.each([
    ["nitan_teiten_20261018", "nina", "2026年10月18日 ミーグリの定点"],
    ["teiten_nina_20260201", "nina", "2026年2月1日 ミーグリの定点"],
    ["nitan20250628", "nina", "2025年6月28日 ミーグリの定点"],
    ["niitan20251011", "nina", "2025年10月11日 ミーグリの定点"],
    ["teiten_20261018", "whole", "2026年10月18日 ミーグリの定点"],
    ["teiten20251025", "whole", "2025年10月25日 ミーグリの定点"],
    ["日向坂46定点摄像头 260201 [1-6] [BV11b6bB4Ea1]", "whole", "2026年2月1日 ミーグリの定点"],
  ])("%s", (title, cut, shown) => {
    // 日付は題の数字。データの日付がずれていても使わない
    expect(teitenOf(title, jst("2020-01-01"))).toMatchObject({ cut, title: shown });
  });

  it("題に日付の無いものは、データの日付 (JST)", () => {
    const title = "クリフハンガー期間のミーグリの定点カメラ";
    expect(teitenOf(title, jst("2026-03-07"))).toMatchObject({ key: "teiten:2026-03-07", cut: "nina" });
    expect(teitenOf(title)).toBeNull();
  });

  it("同じ日の 2 本は同じキー。ミニライブは定点に入れず、印の置き場所だけ前のまま", () => {
    expect(teitenOf("nitan_teiten_20261108")!.key).toBe(teitenOf("teiten_20261108")!.key);
    expect(teitenOf("2026-11-08 18thシングル ミニライブ（定点）")).toBeNull();
    expect(teitenMarkKey("2026-11-08 18thシングル ミニライブ（定点）")).toBe("teiten:2026-11-08:live");
    expect(teitenMarkKey("18th Mini Live 定点", jst("2026-12-04"))).toBe("teiten:2026-12-04:live");
    expect(teitenOf("日向坂46定点摄像头 MiniLive 260321")).toBeNull();
    expect(teitenMarkKey("日向坂46定点摄像头 MiniLive 260321")).toBe("teiten:2026-03-21:live");
    expect(teitenMarkKey("teiten_20261108")).toBe("teiten:2026-11-08");
    expect(teitenMarkKey("minilive_fixedcam_20260321")).toBeNull();
  });

  it.each(["teiten_20261399", "nitan_greeting_2509", "insta_nitan_20261108", "5thgenlive_0716_nitan00207106", "parts_00031", "定点の見本"])("定点ではない: %s", (title) => {
    expect(teitenOf(title, jst("2026-11-08"))).toBeNull();
  });

  it("日向坂ちゃんねるの回は、題に定点とあっても定点に入れない", () => {
    const a = { title: "リアルミーグリin京都の裏側に潜入！定点カメラも置いてみたよ！", canonicalDate: jst("2026-12-30"), durationSec: 900, storageKey: "d", tags: ["日向坂ちゃんねる"], nina: true };
    expect(placeVideo({ ...a, sources: [{ url: "https://www.youtube.com/watch?v=abcdefghijk", publisher: "日向坂ちゃんねる" }] })?.group).toBe("hinachan");
    expect(placeVideo({ ...a, title: "teiten_20261108", tags: [], sources: [] })?.group).toBe("teiten");
  });
});

describe("1 行にまとめた動画", () => {
  const whole = { id: "whole", group: "teiten", title: "t", no: null, sec: 2260, cut: "全体", by: "drive" } as WatchVideo;
  const row = { ...whole, id: "nina", sec: 96, cut: "にぃたんの所だけ", date: "2026-11-08", others: [whole] } as WatchVideo;

  it("中の 2 本目も番号で見つかり、長さは両方出す (日付は題にある)", () => {
    expect(findVideo([row], "whole")).toBe(whole);
    expect(metaText(row, "2026").replaceAll(String.fromCharCode(160), " ")).toBe("にぃたんの所だけ 1:36　全体 37:40");
  });

  it("印: 見た・クリップは合わせ、続きは最後に見た方、「し切った」は 1 つ目", () => {
    const m = rowMark(row, {
      nina: { ...NO_VIDEO_MARK, clips: 1, done: { material: "2026-12-01" }, readAt: "2026-12-01", seenAt: "2026-12-01" },
      whole: { ...NO_VIDEO_MARK, clips: 2, clippedAt: "2026-12-02", position: 60, seenAt: "2026-12-02" },
    });
    expect(m).toEqual({ clips: 3, clippedAt: "2026-12-02", readAt: "2026-12-01", done: { material: "2026-12-01" }, position: 60, cut: "全体", seenAt: "2026-12-02" });
    expect(rowMark(row, {})).toEqual(NO_VIDEO_MARK);
  });

  it("ミニライブは 1 本ずつ済みにし、行は全部そろったら済み", () => {
    const live = { ...row, group: "minilive", others: [{ ...whole, group: "minilive" }] } as WatchVideo;
    const done = (name: string) => ({ ...NO_VIDEO_MARK, done: { [name]: "2026-12-01" } });
    expect(rowMark(live, { nina: done("material") }).done).toEqual({});
    expect(rowMark(live, { nina: done("material"), whole: done("material") }).done).toEqual({ material: "2026-12-01" });
  });
});
