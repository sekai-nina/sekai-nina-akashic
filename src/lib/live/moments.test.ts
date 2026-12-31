import { describe, expect, it } from "vitest";
import { momentOf, pressedSec, songAt, songClock } from "./moments";

// 2 曲目のファイルは、1 曲目の終わりに 10 秒重なって切ってある
const song = (title: string, startSec: number, headSec: number, endSec: number, durationSec: number, videoAssetId = "v1") => ({ clip: { title, videoAssetId, startSec, headSec, endSec, durationSec } });
const takes = [song("曲1", 0, 10, 100, 102), song("曲2", 90, 30.4, 200, 205), { clip: null }];

describe("ライブの時刻と曲", () => {
  it("重なる所は、曲の中にある方を選ぶ", () => {
    expect(songAt(takes, "v1", 95)?.clip.title).toBe("曲1");
    expect(songAt(takes, "v1", 101)?.clip.title).toBe("曲1"); // 曲の間は、先のファイル
    expect(songAt(takes, "v1", 130)?.clip.title).toBe("曲2");
    expect(songAt(takes, "v1", 400)).toBeNull();
    expect(songAt(takes, "v2", 95)).toBeNull();
  });

  it("曲の頭からの時刻で読み書きし、戻しても同じ秒になる", () => {
    const c = songClock(takes[1].clip!);
    expect(c.format(120)).toBe("0:00");
    expect(c.format(205)).toBe("1:25");
    expect(c.format(108)).toBe("−0:12");
    for (const sec of [100, 108, 120, 205]) expect(c.parse(c.format(sec))).toBe(sec);
    expect(c.parse("125")).toBe(205);
    expect(c.parse("-0:12")).toBe(108);
    expect(c.parse("−5:00")).toBeNull(); // 動画の頭より前
    expect(c.parse("")).toBeNull();
    expect(c.parse("あ")).toBeNull();
  });

  it("頭の少し前から流している間に押したら、曲の頭になる", () => {
    const song = takes[1].clip!;
    expect(songClock(song).format(pressedSec(song, 29.4))).toBe("0:00");
    expect(songClock(song).format(pressedSec(song, 40.9))).toBe("0:10");
    expect(songClock(song).format(pressedSec(song, 18.5))).toBe("−0:12"); // 曲の前を見ているとき
  });

  it("曲の外は、全編の中の時刻だけ", () => {
    expect(momentOf(takes, "v1", { start: 205, end: 215 })).toEqual({ time: "1:25〜1:35", song: "曲2" });
    expect(momentOf(takes, "v1", { start: 4000, end: null })).toEqual({ time: "1:06:40", song: null });
    expect(momentOf(takes, "v1", { start: null, end: null })).toEqual({ time: "", song: null });
  });
});
