import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { LARGE_LONG_SIDE, makeLargeImage } from "./index";

function jpeg(width: number, height: number, orientation?: number) {
  const img = sharp({ create: { width, height, channels: 3, background: { r: 200, g: 100, b: 50 } } }).jpeg();
  return (orientation ? img.withMetadata({ orientation }) : img).toBuffer();
}

describe("makeLargeImage", () => {
  it("長い辺を 1920px に縮めて webp にする", async () => {
    const out = await makeLargeImage(await jpeg(4000, 3000));
    expect([out.width, out.height]).toEqual([LARGE_LONG_SIDE, 1440]);
    expect((await sharp(out.data).metadata()).format).toBe("webp");
  });

  it("縦長も長い辺で縮める", async () => {
    const out = await makeLargeImage(await jpeg(1500, 3000));
    expect([out.width, out.height]).toEqual([960, LARGE_LONG_SIDE]);
  });

  it("小さい画像は拡大しない", async () => {
    const out = await makeLargeImage(await jpeg(800, 600));
    expect([out.width, out.height]).toEqual([800, 600]);
  });

  it("EXIF の向き (90° 回転) に合わせて回す", async () => {
    const out = await makeLargeImage(await jpeg(3000, 2000, 6));
    expect([out.width, out.height]).toEqual([1280, LARGE_LONG_SIDE]);
  });
});
