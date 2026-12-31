import { describe, expect, it } from "vitest";
import { thumbsByClip } from "./thumbs";
import { clipIds, isPhoto, thumbCaption, thumbKey, ThumbManifestSchema } from "./thumbs-import";

const rect = { x: 0, y: 0, w: 1, h: 1 };

describe("ライブの絵の目録", () => {
  it("映像のコマと Akashic の写真を混ぜて書ける。日の分からない映像は日を省ける", () => {
    const m = ThumbManifestSchema.parse({ live: "l", thumbs: [{ video: "v", atSec: 1, file: "a.jpg", rect }, { asset: "p", caption: "ブログの写真" }] });
    expect(m.thumbs.map(isPhoto)).toEqual([false, true]);
    expect(m.thumbs[0]).toMatchObject({ date: "", title: "" });
    expect(m.thumbs[1]).toMatchObject({ focusY: 0.5 });
  });

  it("日付の形・範囲の外・知らない項目は断る", () => {
    const bad = (t: object) => ThumbManifestSchema.safeParse({ live: "l", thumbs: [t] }).success;
    expect([bad({ video: "v", atSec: 1, file: "a", rect, date: "7/15" }), bad({ video: "v", atSec: 1, file: "a", rect: { ...rect, w: 2 } }), bad({ asset: "p", caption: "x", url: "https://example.com" }), bad({ asset: "p" })]).toEqual([false, false, false, false]);
  });

  it("説明は 日・呼び分け・曲名。置き場所は中身で決まる", () => {
    expect(thumbCaption({ date: "2026-07-05", label: "昼公演", title: "曲A" })).toBe("7/5 昼公演 曲A");
    expect(thumbCaption({ date: "", label: "", title: "" })).toBe("");
    expect(thumbKey("live", "a".repeat(64))).toBe(`live-thumbs/live/${"a".repeat(20)}.webp`);
  });

  it("同じ公演の同じ曲に 1 枚だけ結ぶ。2 回披露した曲は何曲目かで分け、もう絵のある曲には結ばない", () => {
    const clip = (id: string, position: number, title: string, date = "2026-07-05") => ({ id, date, label: "", position, title });
    const clips = [clip("a1", 0, "曲A"), clip("b", 1, "曲B"), clip("a2", 8, "曲A"), clip("a3", 0, "曲A", "2026-07-06")];
    const thumb = (title: string, position?: number) => ({ date: "2026-07-05", label: "", title, position, video: "v", atSec: 1, file: "a.jpg", rect });
    expect(clipIds([thumb("曲A", 8), thumb("曲B"), thumb("曲B"), thumb("曲C"), thumb(""), { asset: "p", caption: "写真", focusY: 0.5 }], clips, [])).toEqual(["a2", "b", null, null, null, null]);
    expect(clipIds([thumb("曲A", 0), thumb("曲B")], clips, ["a1"])).toEqual([null, "b"]);
  });

  it("曲の行には、その曲の先の絵を出す", () => {
    const t = (id: string, songClipId: string | null) => ({ id, songClipId, caption: "", url: "", focusY: 0.5, fromVideo: true, chosen: false });
    expect(thumbsByClip([t("1", "a"), t("2", "a"), t("3", null)])).toEqual({ a: t("1", "a") });
  });
});
