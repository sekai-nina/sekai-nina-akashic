import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { smallSketch } from "./sketch-small";
import { uploadSketch } from "./sketch-store";

const uploadToR2 = vi.hoisted(() => vi.fn());
vi.mock("@/lib/r2", () => ({ uploadToR2, deleteFromR2: vi.fn() }));

describe("smallSketch", () => {
  it.each([
    ["meetgreet/a1/sketch/1700-0.png", "meetgreet/a1/sketch/1700-0-s.webp"],
    ["live/b2/sketch/upload-uuid.png", "live/b2/sketch/upload-uuid-s.webp"],
    ["https://r2.example.com/meetgreet/style-reference/17.png", "https://r2.example.com/meetgreet/style-reference/17-s.webp"],
  ])("%s", (key, small) => expect(smallSketch(key)).toBe(small));

  it.each(["meetgreet/a1/refs/x.webp", "dossiers/d/i/image.webp", "dossiers/d/i/image.png", "live/b2/frames/x.png", "", "data:image/png;base64,AA"])(
    "スケッチでないもの (%s) は null",
    (key) => expect(smallSketch(key)).toBeNull(),
  );
});

describe("uploadSketch", () => {
  beforeEach(() => {
    uploadToR2.mockReset().mockResolvedValue("url");
  });
  const key = "live/b2/sketch/1-0.png";

  it("原本はそのまま、隣に長辺 960px の WebP を置く", async () => {
    const png = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: "#fde" } }).png().toBuffer();
    await uploadSketch(key, png);
    expect(uploadToR2).toHaveBeenCalledWith(key, png, "image/png");
    const [, small] = uploadToR2.mock.calls.find(([k]) => k === "live/b2/sketch/1-0-s.webp")!;
    expect(await sharp(small).metadata()).toMatchObject({ format: "webp", width: 640, height: 960 });
  });

  it("小さい版が作れなくても原本は置く。原本が置けなければ失敗", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await uploadSketch(key, Buffer.from("not an image"));
    expect(uploadToR2).toHaveBeenCalledTimes(1);
    uploadToR2.mockRejectedValue(new Error("R2"));
    await expect(uploadSketch(key, Buffer.from("x"))).rejects.toThrow("R2");
  });
});
