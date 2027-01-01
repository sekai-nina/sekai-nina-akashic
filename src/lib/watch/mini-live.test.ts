import { describe, expect, it } from "vitest";
import { placeVideo } from "./groups";
import { liveOfMini, miniLiveOf } from "./mini-live";

const jst = (d: string) => new Date(`${d}T00:00:00+09:00`);

describe("ミニライブの全編の映像", () => {
  it.each([
    ["2026-08-14 応募者全員当選！17thシングル「Kind of love」ミニライブ・アーカイブ配信（定点）", "fixed", 17, "2026-08-14"],
    ["【日向坂46】15单 Mini Live 定点摄像头版本／15thシングル「お願いバッハ！」ミニライブ 定点カメラ 251108 [BV1fb1QBWEex]", "fixed", 15, "2025-11-08"],
    ["富田鈴花毕业典礼 & 14th单曲「Love yourself!」Mini Live 定点摄像头版本 250711 [BV1xhugzLEie]", "fixed", 14, "2025-07-11"],
    ["minilive_fixedcam_20260321", "fixed", null, "2026-03-21"],
    ["teiten_minilive_20261204", "fixed", null, "2026-12-04"],
    ["2026-08-28 応募者全員当選！17thシングル「Kind of love」ミニライブ・メンバー解説付き配信", "commentary", 17, "2026-08-28"],
    ["2027-03-05 19thシングル「見本」ミニライブ・メンバー解説つき配信", "commentary", 19, "2027-03-05"],
    ["2027-03-05 19thシングル「見本」ミニライブ メンバー解説配信", "commentary", 19, "2027-03-05"],
    ["minilive_commentary_20260327", "commentary", null, "2026-03-27"],
    ["応募者全員当選！18thシングル「見本」ミニライブ", "full", 18, "2020-01-01"],
    ["15枚目シングル『お願いバッハ！』ミニライブ", "full", 15, "2020-01-01"],
    ["卒業セレモニー&14thシングル「見本」ミニライブ 250627".normalize("NFD"), "full", 14, "2025-06-27"],
    ["minilive_20260313", "full", null, "2026-03-13"],
  ])("%s", (title, cut, single, date) => {
    expect(miniLiveOf(title, jst("2020-01-01"), ["ライブ"])).toEqual({ cut, single, date });
    expect(placeVideo({ title, canonicalDate: null, durationSec: 4000, storageKey: "d", tags: ["ライブ"], sources: [], nina: true })?.group).toBe("minilive");
  });

  it.each(["teiten_20261108", "日向坂46定点摄像头 260201 [1-6]", "17thシングル ミニライブの見どころ解説", "ミニライブの告知"])("入れない: %s", (title) => {
    expect(miniLiveOf(title, null, ["ライブ"])).toBeNull();
  });

  it("定点でないものは、ライブのタグが無ければ入れない (宣伝・切り抜き)", () => {
    expect(miniLiveOf("18thシングル ミニライブ")).toBeNull();
    expect(miniLiveOf("18thシングル ミニライブ（定点）")).toMatchObject({ cut: "fixed" });
  });

  it("どのライブのものかは番号で決め、番号の無いものだけ直前のミニライブにする", () => {
    const lives = [
      { id: "l15", name: "15thシングル「見本」ミニライブ", date: "2025-10-31" },
      { id: "l16", name: "16thシングル「見本」ミニライブ", date: "2026-03-13" },
    ];
    const of = (title: string) => liveOfMini(miniLiveOf(title, null, ["ライブ"])!, lives)?.id;
    // 日付は 16 枚目に近くても、番号のほうを使う
    expect(of("15thシングル ミニライブ（定点）260320")).toBe("l15");
    expect(of("17thシングル ミニライブ（定点）260320")).toBeUndefined();
    expect(of("minilive_fixedcam_20260321")).toBe("l16");
    expect(of("minilive_20260313")).toBe("l16");
    expect(of("minilive_commentary_20260327")).toBe("l16");
    expect(of("minilive_fixedcam_20260601")).toBeUndefined();
    expect(of("minilive_fixedcam_20260301")).toBeUndefined();
  });
});
