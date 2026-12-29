import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { alignFigure, FOOT_AT, HEAD_AT, measureFigure } from "./figure-align";

const W = 512, H = 768;
/** 頭 (丸)・体・脚と、`hand` があれば頭より高く上げた手 */
const draw = (o: { head: number; foot: number; x?: number; hand?: number; bg?: string }) => {
  const x = o.x ?? 256;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="${o.bg ?? "#fff"}"/>
    <circle cx="${x}" cy="${o.head + 40}" r="40" fill="#222"/><rect x="${x - 60}" y="${o.head + 80}" width="120" height="${o.foot - o.head - 80}" fill="#446"/>
    ${o.hand === undefined ? "" : `<rect x="${x + 110}" y="${o.hand}" width="24" height="220" fill="#333"/>`}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
};
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(3);

describe("頭と足元をそろえる", () => {
  it.each([["小さい", { head: 110, foot: 690 }], ["大きい", { head: 20, foot: 750 }], ["左に寄っている", { head: 90, foot: 700, x: 200 }]])("%s絵でも、頭と靴の底が同じ高さになる", async (_, o) => {
    const m = (await measureFigure(await alignFigure(await draw(o))))!;
    near(m.head, H * HEAD_AT);
    near(m.foot, H * FOOT_AT);
    near(m.headX, W / 2);
    expect([m.width, m.height]).toEqual([W, H]);
  });

  it("上げた手は頭と数えない。手も切れずに残る", async () => {
    const m = (await measureFigure(await alignFigure(await draw({ head: 110, foot: 690, hand: 80 }))))!;
    near(m.head, H * HEAD_AT);
    expect(m.top).toBeLessThan(m.head - 20);
  });

  it("背景が白くない絵・直しすぎになる絵・画像でないものは、そのまま返す", async () => {
    for (const input of [await draw({ head: 110, foot: 690, bg: "#88a" }), await draw({ head: 400, foot: 700 }), Buffer.from("画像ではない")]) expect(await alignFigure(input)).toBe(input);
  });
});
