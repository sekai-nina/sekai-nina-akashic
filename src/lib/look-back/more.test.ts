import { describe, expect, it } from "vitest";
import { arrangePieces, moreSequence, moreTitle, pieceLabel, type MoreRow } from "./more";

const at = new Date("2026-11-01T00:00:00Z");
const row = (key: string, done: string[] = []): MoreRow => ({ key, title: key, date: null, photos: 0, videos: 0, voice: false, clips: 0, done: Object.fromEntries(done.map((v) => [v, at.toISOString()])) });

describe("見返すの「ほか」", () => {
  it("まだのものを開いたらまだだけを、済みのもの・観点なしなら全部を並べる", () => {
    const rows = [row("a", ["v"]), row("b"), row("c")];
    expect(moreSequence(rows, "b", "v")).toEqual({ keys: ["b", "c"], undone: true });
    expect(moreSequence(rows, "a", "v")).toEqual({ keys: ["a", "b", "c"], undone: false });
    expect(moreSequence(rows, "b", null)).toEqual({ keys: ["a", "b", "c"], undone: false });
    // 一覧に無いもの (数に入らない素材を URL で開いた)
    expect(moreSequence(rows, "x", null)).toEqual({ keys: ["x"], undone: false });
  });

  it("誌面は表紙・ページ順、ストーリーズは日付順", () => {
    const p = (title: string, day = 1) => ({ title, canonicalDate: new Date(Date.UTC(2026, 10, day)), createdAt: at });
    const names = (key: "magazine" | "instagram", list: ReturnType<typeof p>[]) => arrangePieces(key, list).map((x) => x.title);
    expect(names("magazine", [p("誌 p.010"), p("誌 p.9", 2), p("誌 表紙", 3), p("誌 p.001")])).toEqual(["誌 表紙", "誌 p.001", "誌 p.9", "誌 p.010"]);
    expect(names("instagram", [p("a story 2026/11/02 10:00", 2), p("a story 2026/11/01 12:00")])).toEqual(["a story 2026/11/01 12:00", "a story 2026/11/02 10:00"]);
  });

  it("機械的な題を、人が読める名前にする", () => {
    expect(moreTitle("instagram", "hinatazaka46 story 2026/09/30 14:59")).toBe("日向坂46のストーリーズ");
    expect(moreTitle("instagram", "見本の投稿")).toBe("見本の投稿");
    expect(moreTitle("magazine", "見本の誌 12月号\n")).toBe("見本の誌 12月号");
    expect(pieceLabel("magazine", "見本の誌 12月号 p.012", "見本の誌 12月号\n", 3)).toBe("p.012");
    expect(pieceLabel("instagram", "x story 2026/09/30 14:59", "x story 2026/09/30 14:59", 0)).toBe("9/30 14:59");
    expect(pieceLabel("radio", "見本の放送", "別の題", 0)).toBe("1つ目");
  });
});
