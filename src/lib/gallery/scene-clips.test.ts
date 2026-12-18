import { describe, expect, it } from "vitest";
import { formatSceneTime, sceneClips, sceneCopyKey, type SceneFileRef } from "./scene-clips";

const f = (id: string, slot: string, playbackKey: string | null = null): SceneFileRef => ({ id, slot, playbackKey });

describe("sceneClips", () => {
  const files = [
    f("c2", "C0002"),
    f("c1", "C0001", "scenes/c1.mp4"),
    f("s1", "S0001"),
    f("t1", "thumb-S0001", "scenes/t1.jpg"),
    f("s2", "S0002"),
  ];

  it("mp4 のある場面を開始の早い順に返し、表紙はスクショの縮小を使う", () => {
    const result = {
      duration: 900,
      scenes: [
        { id: "scene-2", start: 300, end: 330, videoFileId: "c2", posterFileId: "s2", shots: [] },
        { id: "scene-1", start: 10, end: 40.5, videoFileId: "c1", posterFileId: "s1", shots: [] },
      ],
    };
    const clips = sceneClips(result, files);
    expect(clips.map((c) => c.sceneId)).toEqual(["scene-1", "scene-2"]);
    expect(clips[0]).toMatchObject({ startSec: 10, endSec: 40.5, clip: { id: "c1" }, poster: { id: "t1" } });
    // 縮小が無ければスクショそのもの
    expect(clips[1].poster?.id).toBe("s2");
  });

  it("短い動画 (mp4 の無い場面)・壊れた場面・見つからないファイルは外す", () => {
    const result = {
      scenes: [
        { id: "a", start: 0, end: 30, videoFileId: null, posterFileId: "s1" },
        { id: "b", start: 5, end: 5, videoFileId: "c1", posterFileId: "s1" },
        { id: "c", start: "x", end: 9, videoFileId: "c1" },
        { id: "d", start: 1, end: 9, videoFileId: "missing" },
        null,
      ],
    };
    expect(sceneClips(result, files)).toEqual([]);
  });

  it("scenes の無い result は空", () => {
    expect(sceneClips({}, files)).toEqual([]);
    expect(sceneClips(null, files)).toEqual([]);
    expect(sceneClips({ scenes: "x" }, files)).toEqual([]);
  });

  it("表紙が無い場面は poster が null", () => {
    const clips = sceneClips({ scenes: [{ id: "a", start: 0, end: 9, videoFileId: "c1" }] }, files);
    expect(clips[0].poster).toBeNull();
  });
});

describe("sceneCopyKey", () => {
  it("mp4 と画像で拡張子を分ける", () => {
    expect(sceneCopyKey({ id: "x", mimeType: "video/mp4" })).toBe("scenes/x.mp4");
    expect(sceneCopyKey({ id: "y", mimeType: "image/jpeg" })).toBe("scenes/y.jpg");
  });
  it("分析し直して Drive のファイルが替わると key も替わる (古い切り抜きを使い回さない)", () => {
    const a = sceneCopyKey({ id: "x", mimeType: "video/mp4", storageKey: "1AbC_d-e" });
    const b = sceneCopyKey({ id: "x", mimeType: "video/mp4", storageKey: "1XyZ" });
    expect(a).toBe("scenes/x-1AbC_d-e.mp4");
    expect(a).not.toBe(b);
    expect(sceneCopyKey({ id: "x", mimeType: "image/jpeg", storageKey: "../a/b" })).toBe("scenes/x-ab.jpg");
  });
});

describe("formatSceneTime", () => {
  it("1 時間未満は分:秒、以上は時:分:秒", () => {
    expect(formatSceneTime(65.9)).toBe("1:05");
    expect(formatSceneTime(3723)).toBe("1:02:03");
    expect(formatSceneTime(-1)).toBe("0:00");
  });
});
