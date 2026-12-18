import { describe, expect, it } from "vitest";
import { galleryFilterKey, galleryPageSlice, parseGalleryParams } from "./filters";

describe("parseGalleryParams", () => {
  it("face と entityIds と kind を読む", () => {
    expect(parseGalleryParams(new URLSearchParams("entityIds=a,b&kind=image&face=a"))).toEqual({
      entityIds: ["a", "b"],
      kind: "image",
      faceEntityId: "a",
      includeAudio: false,
      clipsOnly: false,
      largeFace: false,
    });
  });

  it("知らない kind と空の face は無視する", () => {
    expect(parseGalleryParams(new URLSearchParams("entityId=a&kind=text&face="))).toMatchObject({
      entityIds: ["a"],
      kind: null,
      faceEntityId: null,
    });
  });

  it("audio=1 / clips=1 / large=1 を読む", () => {
    const f = parseGalleryParams(new URLSearchParams("audio=1&clips=1&large=1"));
    expect([f.includeAudio, f.clipsOnly, f.largeFace]).toEqual([true, true, true]);
    const g = parseGalleryParams(new URLSearchParams(""));
    expect([g.includeAudio, g.clipsOnly, g.largeFace]).toEqual([false, false, false]);
  });
});

describe("galleryFilterKey", () => {
  it("エンティティの順や重複が違っても同じキーになり、読み戻せる", () => {
    const a = galleryFilterKey({ entityIds: ["b", "a", "b"], faceEntityId: "a", largeFace: true, includeAudio: true });
    const b = galleryFilterKey({ entityIds: ["a", "b"], faceEntityId: "a", largeFace: true, includeAudio: true });
    expect(a).toBe(b);
    expect(parseGalleryParams(new URLSearchParams(a))).toEqual({
      entityIds: ["a", "b"],
      kind: null,
      faceEntityId: "a",
      includeAudio: true,
      clipsOnly: false,
      largeFace: true,
    });
  });

  it("効かない組み合わせは落とす (切り抜きだけの顔・大きさ、顔なしの大きさ)", () => {
    expect(galleryFilterKey({ entityIds: ["a"], clipsOnly: true, faceEntityId: "a", largeFace: true })).toBe(
      galleryFilterKey({ entityIds: ["a"], clipsOnly: true })
    );
    expect(galleryFilterKey({ entityIds: ["a"], largeFace: true })).toBe(galleryFilterKey({ entityIds: ["a"] }));
  });
});

describe("galleryPageSlice", () => {
  const ids = ["a", "b", "c", "d", "e"];

  it("最初のページと続き", () => {
    expect(galleryPageSlice(ids, null, 2)).toEqual({ pageIds: ["a", "b"], nextCursor: "b" });
    expect(galleryPageSlice(ids, "b", 2)).toEqual({ pageIds: ["c", "d"], nextCursor: "d" });
    expect(galleryPageSlice(ids, "d", 2)).toEqual({ pageIds: ["e"], nextCursor: null });
  });

  it("ちょうど割り切れる最後のページは続きを出さない", () => {
    expect(galleryPageSlice(["a", "b"], null, 2)).toEqual({ pageIds: ["a", "b"], nextCursor: null });
  });

  it("一覧に無い cursor は空で終える", () => {
    expect(galleryPageSlice(ids, "zz", 2)).toEqual({ pageIds: [], nextCursor: null });
  });

  it("空の一覧", () => {
    expect(galleryPageSlice([], null, 40)).toEqual({ pageIds: [], nextCursor: null });
  });
});
