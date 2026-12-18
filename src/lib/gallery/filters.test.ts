import { describe, expect, it } from "vitest";
import { galleryWhere, parseGalleryParams } from "./filters";

describe("galleryWhere", () => {
  it("顔認識の絞り込みは auto と confirmed だけを数える", () => {
    const where = galleryWhere({ entityIds: ["nina"], faceEntityId: "nina" });
    expect(where.AND).toEqual([
      { entities: { some: { entityId: "nina" } } },
      {
        faceDetections: {
          some: {
            OR: [
              { status: "auto", predictedEntityId: "nina" },
              { status: "confirmed", confirmedEntityId: "nina" },
            ],
          },
        },
      },
    ]);
  });

  it("切り抜きを写した動画は顔認識の結果が無くても通す", () => {
    const where = galleryWhere({ entityIds: ["nina"], faceEntityId: "nina", sceneClipAssetIds: ["v1", "v2"] });
    expect(where.AND).toEqual([
      { entities: { some: { entityId: "nina" } } },
      {
        OR: [
          {
            faceDetections: {
              some: {
                OR: [
                  { status: "auto", predictedEntityId: "nina" },
                  { status: "confirmed", confirmedEntityId: "nina" },
                ],
              },
            },
          },
          { id: { in: ["v1", "v2"] } },
        ],
      },
    ]);
  });

  it("顔認識を切ればタグだけで絞る", () => {
    const where = galleryWhere({ entityIds: ["nina", "blog"], kind: "video" });
    expect(where.kind).toBe("video");
    expect(where.AND).toEqual([
      { entities: { some: { entityId: "nina" } } },
      { entities: { some: { entityId: "blog" } } },
    ]);
  });

  it("条件が無ければ画像と動画のサムネイルがあるものすべて", () => {
    expect(galleryWhere({ entityIds: [] })).toEqual({
      kind: { in: ["image", "video"] },
      thumbnailUrl: { not: null },
    });
  });
});

describe("parseGalleryParams", () => {
  it("face と entityIds と kind を読む", () => {
    expect(parseGalleryParams(new URLSearchParams("entityIds=a,b&kind=image&face=a"))).toEqual({
      entityIds: ["a", "b"],
      kind: "image",
      faceEntityId: "a",
      includeAudio: false,
    });
  });

  it("知らない kind と空の face は無視する", () => {
    expect(parseGalleryParams(new URLSearchParams("entityId=a&kind=text&face="))).toEqual({
      entityIds: ["a"],
      kind: null,
      faceEntityId: null,
      includeAudio: false,
    });
  });
});

describe("galleryWhere (音声も加える)", () => {
  it("音声は顔認識・種類の絞り込みを掛けず、エンティティと再生用コピーだけで絞る", () => {
    const where = galleryWhere({ entityIds: ["nina"], kind: "image", faceEntityId: "nina", includeAudio: true });
    expect(where.OR).toHaveLength(2);
    const [visual, audio] = where.OR!;
    expect(visual.kind).toBe("image");
    expect(audio).toEqual({
      kind: "audio",
      playbackKey: { not: null },
      AND: [{ entities: { some: { entityId: "nina" } } }],
    });
  });

  it("audio=1 を読む", () => {
    expect(parseGalleryParams(new URLSearchParams("audio=1")).includeAudio).toBe(true);
    expect(parseGalleryParams(new URLSearchParams("")).includeAudio).toBe(false);
  });
});
