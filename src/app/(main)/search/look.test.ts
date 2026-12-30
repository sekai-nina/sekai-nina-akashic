import { describe, expect, it } from "vitest";
import { formatLook, parseLook, resolveView, sizeOf, smallThumb, type Look, type PhotoSize } from "./look";

const look = (view: Look["view"], size: PhotoSize = "s"): Look => ({ view, size });

describe("検索の見え方", () => {
  it("控えが無い・壊れているときは中", () => {
    expect(parseLook(undefined)).toBeNull();
    expect(parseLook("gallery-xl")).toBeNull();
    expect(sizeOf(parseLook("gallery-xl"))).toBe("m");
    expect(parseLook(formatLook(look("gallery")))).toEqual(look("gallery"));
  });

  it("一覧を選んでも、写真の大きさは残る", () => {
    expect(sizeOf(parseLook("list-l"))).toBe("l");
  });

  it("URL の指定がいちばん強い", () => {
    expect(resolveView({ view: "list", kinds: ["image"], remembered: look("gallery") })).toBe("list");
    expect(resolveView({ view: "gallery", kinds: [], remembered: look("list") })).toBe("gallery");
  });

  it("まだ選んでいなければ、画像・動画だけのときに写真で出す", () => {
    expect(resolveView({ kinds: [], remembered: null })).toBe("list");
    expect(resolveView({ kinds: ["image", "video"], remembered: null })).toBe("gallery");
    expect(resolveView({ kinds: ["image", "text"], remembered: null })).toBe("list");
  });

  it("前に選んだ見え方で開く", () => {
    expect(resolveView({ kinds: [], remembered: look("gallery") })).toBe("gallery");
    expect(resolveView({ kinds: ["image"], remembered: look("list") })).toBe("list");
  });

  it("文や音声を探しているときは、写真を選んでいても一覧 (写真の並びには出ないため)", () => {
    expect(resolveView({ kinds: ["text"], remembered: look("gallery") })).toBe("list");
    expect(resolveView({ kinds: ["image", "audio"], remembered: look("gallery") })).toBe("list");
    expect(resolveView({ kinds: [], target: "texts", remembered: look("gallery") })).toBe("list");
  });

  it("小さい版は、R2 の 640px の画像にだけある", () => {
    expect(smallThumb("https://r2.example/thumbnails/a1/gallery.webp")).toBe("https://r2.example/thumbnails/a1/list.webp");
    expect(smallThumb("/api/drive-image/abc")).toBeNull();
    expect(smallThumb("https://example.com/a.jpg")).toBeNull();
  });
});
