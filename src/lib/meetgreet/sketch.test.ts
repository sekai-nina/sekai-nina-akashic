import { describe, expect, it } from "vitest";
import sharp from "sharp";

import { padToCardAspect, toUploadedSketch } from "./sketch";
import {
  buildSketchPrompt,
  LIVE_SKETCH_ADDENDUM,
  SKETCH_FIXED_RULES,
  SKETCH_PROMPT,
  sketchAddendumFor,
  sketchRevisionSection,
} from "./sketch-prompt";
import { maxReferencePhotos, MAX_IMAGE_INPUTS } from "./config";

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 10, g: 20, b: 30 } } })
    .png()
    .toBuffer();

describe("toUploadedSketch", () => {
  const size = async (b: Buffer) => {
    const m = await sharp(b).metadata();
    return [m.format, m.width, m.height];
  };

  it("収まる絵は、縦横も画素も変えない (切らない・余白を足さない)", async () => {
    const src = await solid(1733, 907);
    const out = await toUploadedSketch(src);
    expect(await size(out)).toEqual(["png", 1733, 907]);
    expect((await sharp(out).raw().toBuffer()).equals(await sharp(src).raw().toBuffer())).toBe(true);
  });

  it("大きすぎる絵は縦横比のまま縮める", async () => {
    expect(await size(await toUploadedSketch(await solid(3000, 1500)))).toEqual(["png", 2048, 1024]);
  });

  it("スマホの写真の向きを直す", async () => {
    const src = await sharp(await solid(40, 20)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect(await size(await toUploadedSketch(src))).toEqual(["png", 20, 40]);
  });

  it("透明な所は白にする", async () => {
    const src = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    expect([...(await sharp(await toUploadedSketch(src)).raw().toBuffer())].every((v) => v === 255)).toBe(true);
  });

  it("使えないものは、何がだめかを日本語で返す", async () => {
    await expect(toUploadedSketch(Buffer.from("文字"))).rejects.toThrow("画像として読めませんでした");
    await expect(toUploadedSketch(await sharp(await solid(4, 4)).gif().toBuffer())).rejects.toThrow("GIF は使えません");
    await expect(toUploadedSketch(await solid(9000, 6000))).rejects.toThrow("画像の縦横が大きすぎます (9000×6000)");
    await expect(toUploadedSketch((await solid(400, 400)).subarray(0, 200))).rejects.toThrow("画像が壊れていて");
  });
});

describe("padToCardAspect", () => {
  it("1536x1024 を 1956x1024 (1.91:1) にする", async () => {
    const out = await padToCardAspect(await solid(1536, 1024));
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([1956, 1024]);
    expect(meta.width! / meta.height!).toBeCloseTo(1.91, 2);
  });

  it("足すのは左右だけで、生成物は切らない", async () => {
    const out = await padToCardAspect(await solid(1536, 1024));
    const meta = await sharp(out).metadata();
    expect(meta.height).toBe(1024); // 上下は触らない
    // 中央は元の色のまま、左端は白で埋まっている
    const center = await sharp(out).extract({ left: 978, top: 512, width: 1, height: 1 }).raw().toBuffer();
    const edge = await sharp(out).extract({ left: 0, top: 512, width: 1, height: 1 }).raw().toBuffer();
    expect([center[0], center[1], center[2]]).toEqual([10, 20, 30]);
    expect([edge[0], edge[1], edge[2]]).toEqual([255, 255, 255]);
  });

  it("既に 1.91:1 より横長なら何もしない", async () => {
    const src = await solid(2400, 1024);
    expect(await padToCardAspect(src)).toBe(src);
  });

  it("正方形でも 1.91:1 に揃う", async () => {
    const meta = await sharp(await padToCardAspect(await solid(1024, 1024))).metadata();
    expect([meta.width, meta.height]).toEqual([1956, 1024]);
  });

  it("画像として読めなければ例外", async () => {
    await expect(padToCardAspect(Buffer.from("not an image"))).rejects.toThrow();
  });
});

describe("参照枚数の上限", () => {
  it("基準スケッチのぶんを差し引く", () => {
    expect(maxReferencePhotos(false)).toBe(MAX_IMAGE_INPUTS - 1);
  });

  it("作り直しでは直す候補のぶんもう 1 枚減る (合計が上限を超えない)", () => {
    // 写真 + 直す候補 + 基準スケッチ <= MAX_IMAGE_INPUTS
    expect(maxReferencePhotos(true) + 1 + 1).toBeLessThanOrEqual(MAX_IMAGE_INPUTS);
  });
});

describe("buildSketchPrompt", () => {
  it("追加指示が無ければ元のまま", () => {
    expect(buildSketchPrompt("")).toBe(SKETCH_PROMPT);
    expect(buildSketchPrompt("   ")).toBe(SKETCH_PROMPT);
  });

  it("追加指示は末尾に足す (元の指示は消さない)", () => {
    const out = buildSketchPrompt("中央はツインテールで");
    expect(out.startsWith(SKETCH_PROMPT)).toBe(true);
    expect(out).toContain("中央はツインテールで");
  });

  it("写真に無い髪型を足させない (例にツインテールを挙げない・基準スケッチの髪型を持ち込まない)", () => {
    expect(SKETCH_PROMPT).not.toContain("ツインテール版");
    expect(SKETCH_PROMPT).toContain("今回の写真で確認できない髪型を、基準スケッチから持ち込まないでください");
    expect(SKETCH_PROMPT).toContain("髪型を変えた補助スケッチは作らず");
  });

  it("写真を写さず、服の絵柄は簡単にし、どの服装か分かる特徴は残す", () => {
    for (const rule of [
      "人物本人の顔立ちや個人性は再現しないでください",
      "元の写真と同じポーズは再現しないでください",
      "身体の向き、構図をそのまま写さないでください",
      "服の絵柄・ロゴ・文字は細かく写さず",
      "色・形・丈・重なりなど、どの服装か分かる特徴は残してください",
    ]) {
      expect(SKETCH_PROMPT).toContain(rule);
    }
  });

  it("追加指示・作り直しの指示・画面で変えた本体のどれでも、譲らない決まりが指示より後ろに来る", () => {
    for (const [out, note] of [
      [buildSketchPrompt("顔も描いて"), "顔も描いて"],
      [buildSketchPrompt(`${LIVE_SKETCH_ADDENDUM}\n写真と同じポーズで`), "写真と同じポーズで"],
      [buildSketchPrompt("ロゴも正確に", "画面で変えた本体"), "ロゴも正確に"],
      [buildSketchPrompt("") + sketchRevisionSection("写真の背景を入れて"), "写真の背景を入れて"],
    ]) {
      expect(out.indexOf(note)).toBeGreaterThan(-1);
      expect(out.lastIndexOf(SKETCH_FIXED_RULES)).toBeGreaterThan(out.indexOf(note));
    }
  });

  it("プロンプトの要となる指示が消えていない", () => {
    // 画像の並び順 (最後が基準スケッチ) と 1.91:1 は実装側が前提にしている。
    // 編集時にうっかり落ちると、生成物が静かに別物になる
    for (const anchor of ["最後の1枚", "1.91:1", "白背景", "禁止事項", "顔は描かない"]) {
      expect(SKETCH_PROMPT).toContain(anchor);
    }
  });
});

describe("sketchAddendumFor", () => {
  it("ミーグリには何も足さない (= #108 以来のプロンプトのまま)、ライブにはステージ衣装の指示を足す", () => {
    expect(sketchAddendumFor("meetgreet")).toBe("");
    expect(sketchAddendumFor("live")).toBe(LIVE_SKETCH_ADDENDUM);
    expect(LIVE_SKETCH_ADDENDUM).toContain("ステージ衣装");
  });

  it("追加指示との連結: ミーグリは追加指示そのもの (空なら空) になる", () => {
    const join = (kind: "meetgreet" | "live", extra: string) =>
      [sketchAddendumFor(kind), extra].filter((s) => s.trim()).join("\n");
    expect(join("meetgreet", "中央はツインテールで")).toBe("中央はツインテールで");
    expect(join("meetgreet", "")).toBe("");
    expect(join("meetgreet", "   ")).toBe("");
    expect(join("live", "アンコール T シャツを補助に")).toBe(`${LIVE_SKETCH_ADDENDUM}\nアンコール T シャツを補助に`);
    expect(join("live", "")).toBe(LIVE_SKETCH_ADDENDUM);
  });
});
