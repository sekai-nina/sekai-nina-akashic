import { describe, expect, it } from "vitest";
import { driveScale } from "./drive-frame";

/** 縮めて重ねる枠の、Drive から見た大きさ */
const seen = (w: number, h: number) => [w / driveScale(w, h), h / driveScale(w, h)];

describe("Drive の枠の縮め方", () => {
  it("縦に持ったスマホでは、ボタンが 1 段に収まる幅で作る", () => {
    for (const w of [320, 375, 402, 440]) expect(seen(w, (w * 580) / 640)[0]).toBeCloseTo(640);
  });
  it("指で操作する画面で、暗い幕の出る枠 (横長・高さ 480px 以下) にならない", () => {
    for (let w = 280; w <= 960; w += 20)
      for (let h = 160; h <= 960; h += 20) {
        const [sw, sh] = seen(w, h);
        expect(sw >= sh && sh <= 480, `${w}x${h}`).toBe(false);
      }
  });
  it("十分に大きい枠は縮めない", () => expect(driveScale(1180, 664)).toBe(1));
});
