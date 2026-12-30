import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { imageCredit, imageRefusal, makeArticleImages } from "./article-images";

vi.mock("@/lib/db", () => ({}));

type Asset = Parameters<typeof imageRefusal>[0];
const source = (s: Partial<Asset["sourceRecords"][number]> = {}) => ({ sourceKind: "url" as const, title: "架空のブログ (2/3)", url: "https://example.com/1", publisher: "架空", ...s });
const asset = (a: Partial<Asset> = {}): Asset => ({ kind: "image", title: "架空の写真", classification: "public", sourceRecords: [source()], texts: [], ...a });

describe("imageRefusal", () => {
  it("公開・内部の画像は入れられる", () => {
    expect(imageRefusal(asset())).toBeNull();
    expect(imageRefusal(asset({ classification: "internal", sourceRecords: [] }))).toBeNull();
  });
  it.each(["confidential", "restricted"] as const)("%s は断る", (classification) => {
    expect(imageRefusal(asset({ classification }))).toMatch(/限定・極秘/);
  });
  it("画像でないものは断る", () => {
    expect(imageRefusal(asset({ kind: "video" }))).toMatch(/画像ではない/);
  });
  it("トークの画像は、題・本文・どれか 1 つの出典で断る", () => {
    expect(imageRefusal(asset({ title: "坂井新奈トーク 2026.1.1 9:00", sourceRecords: [] }))).toMatch(/トーク/);
    expect(imageRefusal(asset({ texts: [{ id: "t" }] }))).toMatch(/トーク/);
    expect(imageRefusal(asset({ sourceRecords: [source(), source({ sourceKind: "other", url: null, title: "架空のトーク", publisher: null })] }))).toMatch(/トーク/);
  });
  it("ゲームのカードはトークではないが、題がトークなら断る", () => {
    const card = [source({ sourceKind: "other", url: null, title: "架空のカード", publisher: "ひなこい" })];
    expect(imageRefusal(asset({ sourceRecords: card }))).toBeNull();
    expect(imageRefusal(asset({ sourceRecords: card, title: "架空のトークの画像" }))).toMatch(/トーク/);
  });
});

describe("imageCredit", () => {
  it("公開のページの素材だけ、引用元のリンクを書く", () => {
    expect(imageCredit(asset())).toBe("引用：[架空のブログ](https://example.com/1)");
    expect(imageCredit(asset({ sourceRecords: [source({ title: "a[b]*c*", url: "https://example.com/x_(1)" })] }))).toBe("引用：[abc](https://example.com/x_%281%29)");
  });
  it("Drive・Discord の場所は書かない", () => {
    expect(imageCredit(asset({ sourceRecords: [source({ sourceKind: "drive_file" })] }))).toBe("");
    expect(imageCredit(asset({ sourceRecords: [source({ url: "https://cdn.discordapp.com/a.png" })] }))).toBe("");
  });
});

describe("makeArticleImages", () => {
  const photo = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#a33" } });

  it("向きを直し、1600px に縮め、位置情報などを残さない", async () => {
    const bytes = await photo(3000, 2000)
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Model: "MIHON-PHONE" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "35/1 40/1 0/1" } })
      .jpeg()
      .toBuffer();
    expect(bytes.includes("MIHON-PHONE")).toBe(true);
    const { full, small } = await makeArticleImages(bytes);
    for (const [image, height] of [[full, 1600], [small, 640]] as const) {
      const m = await sharp(image).metadata();
      expect([m.format, m.height, m.width! < m.height!]).toEqual(["webp", height, true]);
      expect([m.exif, m.xmp, m.iptc, m.orientation]).toEqual([undefined, undefined, undefined, undefined]);
      expect(image.includes("MIHON-PHONE")).toBe(false);
    }
  });
  it("小さい絵は引き伸ばさない", async () => {
    const { full } = await makeArticleImages(await photo(300, 200).png().toBuffer());
    expect((await sharp(full).metadata()).width).toBe(300);
  });
  it("画像でないもの・SVG は断る", async () => {
    await expect(makeArticleImages(Buffer.from("文"))).rejects.toThrow(/画像として読めません/);
    await expect(makeArticleImages(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'))).rejects.toThrow(/この形式/);
  });
});
