import { describe, expect, it } from "vitest";
import { GenerateLiveSketchSchema, GenerateSketchSchema } from "@/lib/meetgreet/api";
import { frameThumbKey, frameTitle, initialPick, mergeIntoPrevious, outfitSongs, splitFromSong, type LiveFrameView } from "./frames";
import { cropAround, frameKeys, FrameManifestSchema, manifestProblems } from "./frames-import";

const D1 = "2026-07-15";
const D2 = "2026-07-16";
const f = (id: string, date: string, min: number, song: string, outfit: number, extra: Partial<LiveFrameView> = {}): LiveFrameView => ({
  id, date, atMs: min * 60_000, song, outfit, outfitId: null, unsure: false, rejected: false, isRef: false, rect: { x: 0, y: 0, w: 1, h: 1 }, thumbUrl: null, fullUrl: null, ...extra,
});
/** 衣装 1 に 2 日分。b2 は 2 日目だけの曲 */
const FRAMES = [f("a1", D1, 10, "A", 1), f("b1", D1, 20, "B", 1), f("a2", D2, 11, "A", 1), f("b2", D2, 25, "C", 1), f("c1", D1, 40, "D", 2), f("d1", D1, 60, "E", 3)];

describe("衣装の分け方", () => {
  it("名前と曲の並び", () => {
    expect(frameTitle(FRAMES[1])).toBe("衣装 1 7/15 20:00 B");
    expect(outfitSongs(FRAMES.filter((x) => x.outfit === 1))).toEqual(["A", "B", "C"]);
  });

  it("上とまとめると、後ろの番号が詰まる。最初の衣装はまとめられない", () => {
    expect(mergeIntoPrevious(FRAMES, 2)).toEqual([{ id: "c1", outfit: 1 }, { id: "d1", outfit: 2 }]);
    expect(mergeIntoPrevious(FRAMES, 1)).toBeNull();
    expect(mergeIntoPrevious(FRAMES, 9)).toBeNull();
    // 衣装 2 が全部却下なら、3 は見えている 1 とまとまる
    expect(mergeIntoPrevious(FRAMES.map((x) => (x.id === "c1" ? { ...x, rejected: true } : x)), 3)).toEqual([{ id: "d1", outfit: 1 }]);
  });

  it("この曲から別の衣装にすると、その日の後ろだけが移り、後ろの番号がずれる", () => {
    expect(splitFromSong(FRAMES, "b1")).toEqual([{ id: "b1", outfit: 2 }, { id: "c1", outfit: 3 }, { id: "d1", outfit: 4 }]);
  });

  it("同じ曲があれば、もう 1 日も同じ所で分かれる", () => {
    const same = [...FRAMES, f("b3", D2, 22, "B", 1)];
    expect(splitFromSong(same, "b1")!.filter((c) => c.outfit === 2).map((c) => c.id).sort()).toEqual(["b1", "b2", "b3"]);
  });

  it("最初の曲・1 枚だけの衣装では分けられない", () => {
    expect(splitFromSong([FRAMES[0], FRAMES[1]], "a1")).toBeNull();
    expect(splitFromSong(FRAMES, "c1")).toBeNull();
    expect(splitFromSong(FRAMES, "nai")).toBeNull();
  });

  it("最初の選択は 1 着 2 枚。自信なし・却下は入れず、もう参照があればそれだけ", () => {
    const more = [...FRAMES, f("u", D1, 41, "D", 2, { unsure: true }), f("r", D1, 42, "D", 2, { rejected: true })];
    expect(initialPick(more, 15)).toEqual(["a1", "b1", "c1", "d1"]);
    expect(initialPick(more, 3)).toHaveLength(3);
    expect(initialPick([...FRAMES, f("k", D1, 70, "E", 3, { isRef: true })], 15)).toEqual(["k"]);
  });
});

describe("登録の目録", () => {
  const frame = { date: D1, file: "a.jpg", atSec: 72.375, song: "A", outfit: 1, box: [0.45, 0.2, 0.5, 0.3] };
  const manifest = (frames: object[]) => FrameManifestSchema.parse({ live: "L", videos: { [D1]: "v1" }, frames });

  it("置き場所は日付と時刻で決まる", () => {
    expect(frameThumbKey(frameKeys("L", frame).cropKey)).toBe("live-frames/L/2026-07-15-72375-thumb.webp");
    expect(frameKeys("L", frame)).toEqual({ cropKey: "live-frames/L/2026-07-15-72375-crop.webp", fullKey: "live-frames/L/2026-07-15-72375-full.webp" });
  });

  it("切り抜きは画面の中に収まり、顔を含む", () => {
    for (const box of [[0.45, 0.2, 0.5, 0.3], [0, -0.01, 0.2, 0.4], [0.9, 0.7, 0.99, 0.95]] as [number, number, number, number][]) {
      const r = cropAround(box, 1920, 1080);
      expect(Math.min(r.x, r.y)).toBeGreaterThanOrEqual(0);
      expect(Math.max(r.x + r.w, r.y + r.h)).toBeLessThanOrEqual(1.000001);
      const cx = (box[0] + box[2]) / 2;
      expect(cx > r.x && cx < r.x + r.w).toBe(true);
    }
  });

  it("公演日でない・録画が無い・重なり・番号の抜けを見つける", () => {
    expect(manifestProblems(manifest([frame]), [D1])).toEqual([]);
    const bad = manifestProblems(manifest([frame, frame, { ...frame, date: D2, outfit: 3 }]), [D1]);
    expect(bad.join("\n")).toMatch(/公演日ではありません[\s\S]*録画がありません[\s\S]*同じ時刻のコマ[\s\S]*1, 3|同じ時刻のコマ[\s\S]*公演日/);
    expect(bad).toHaveLength(4);
  });
});

describe("スケッチの生成の口", () => {
  it("REST の形はコマを受け取らない。画面の形だけが受け取り、写真 0 枚でも通る", () => {
    expect(GenerateSketchSchema.safeParse({ assetIds: ["a"], frameIds: ["f"] }).success).toBe(false);
    expect(GenerateSketchSchema.safeParse({ assetIds: ["a"] }).success).toBe(true);
    expect(GenerateLiveSketchSchema.safeParse({ frameIds: ["f"] }).success).toBe(true);
    expect(GenerateLiveSketchSchema.safeParse({ assetIds: [] }).success).toBe(false);
  });

  it("コマと写真を合わせて 15 枚まで。作り直しは 14 枚まで", () => {
    const ids = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
    const ok = (a: number, b: number, extra = {}) => GenerateLiveSketchSchema.safeParse({ assetIds: ids(a, "a"), frameIds: ids(b, "f"), ...extra }).success;
    expect([ok(5, 10), ok(6, 10), ok(5, 10, { revisionOf: "k" }), ok(4, 10, { revisionOf: "k" })]).toEqual([true, false, false, true]);
  });
});
