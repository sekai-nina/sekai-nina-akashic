import { describe, expect, it } from "vitest";
import { clipsForSetlist, clipTimes, manifestProblems, rangeProblem, songClipFileName, songClipKey, SongClipManifestSchema } from "./song-clips";

const clip = (over: object = {}) => ({ date: "2026-11-03", label: "", position: 0, title: "曲A", video: "v", file: "a.mp4", startSec: 100, headSec: 130, endSec: 300, unsure: false, ...over });
const shows = [{ date: "2026-11-03", label: "", setlist: [{ position: 0, songId: "s1", title: "曲A" }, { position: 1, songId: "s2", title: "Dash&Rush" }] }];
const check = (clips: object[]) => manifestProblems(SongClipManifestSchema.parse({ live: "l", clips }), shows);

describe("ライブの曲ごとの動画の計算", () => {
  it("目録: セトリと合わない曲・重なり・逆さの時刻を断る", () => {
    expect(check([clip(), clip({ position: 1, title: "Dash＆Rush" })])).toEqual([]);
    expect(check([clip({ title: "曲B" })])[0]).toContain("セトリでは「曲A」");
    expect(check([clip({ position: 5 })])[0]).toContain("セトリにありません");
    expect(check([clip({ date: "2026-11-04" })])[0]).toContain("セトリにありません");
    expect(check([clip(), clip()])).toEqual([expect.stringContaining("2 つあります")]);
    expect(check([clip({ headSec: 99 })])[0]).toContain("ファイルの頭より前");
    expect(check([clip({ endSec: 131 })])[0]).toContain("短すぎ");
  });

  it("全編の時刻を、ファイルの頭からの時刻にする。終わりはファイルの外に出さない", () => {
    expect(clipTimes(clip(), 250_000)).toEqual({ startMs: 100_000, headMs: 30_000, endMs: 200_000 });
    expect(clipTimes(clip(), 199_000).endMs).toBe(199_000);
  });

  it("置き場所は中身で変わる", () => {
    expect(songClipKey("live", clip(), "ab".repeat(32))).toBe("live-songs/live/2026-11-03-01-abababababababab.mp4");
  });

  it("保存するファイル名: 公演・曲順の順に並び、使えない字は全角、長すぎる名前は切る", () => {
    const c = { live: "日向坂46 五期生 LIVE", date: "2026-07-15", label: "", position: 8, title: "ママのドレス" };
    expect(songClipFileName(c)).toBe("2026-07-15 日向坂46 五期生 LIVE 09 ママのドレス.mp4");
    expect(songClipFileName({ ...c, live: 'A/B: "C"', label: "昼公演", title: "どこまで?" })).toBe("2026-07-15 A／B： ＂C＂ 昼公演 09 どこまで？.mp4");
    expect(Buffer.byteLength(songClipFileName({ ...c, live: "あ".repeat(200) }))).toBeLessThanOrEqual(255);
  });

  it("画面で直した頭と終わりを確かめる", () => {
    expect(rangeProblem({ headMs: 0, endMs: 5000 }, 5000)).toBeNull();
    expect(rangeProblem({ headMs: 0, endMs: 5001 }, 5000)).toContain("動画の外");
    expect(rangeProblem({ headMs: -1, endMs: 5000 }, 5000)).toContain("動画の外");
    expect(rangeProblem({ headMs: 1000, endMs: 5000 }, 9000)).toContain("5 秒以上");
  });

  it("セトリに合わせる: 曲順がずれても付いていき、2 回披露した曲は近いほうから、無い曲は null", () => {
    const set = ["曲A", "曲B", "曲C", "曲A"].map((title, position) => ({ position, title }));
    const clips = [{ position: 4, title: "曲A" }, { position: 0, title: "曲A" }, { position: 1, title: "曲C" }];
    expect(clipsForSetlist(set, clips)).toEqual([clips[1], null, clips[2], clips[0]]);
  });
});
