import { describe, expect, it } from "vitest";
import { findCandidates, runs } from "./candidates";
import { countEntry, matchSpans, MAX_OCCURRENCES, sortCorpus } from "./count";
import { cleanText, compilePattern, frequencyLevel, jstMonth, kataToHira, type CorpusDoc } from "./text";

const doc = (assetId: string, at: string, text: string, src: CorpusDoc["src"] = "blog"): CorpusDoc => ({
  assetId,
  at: new Date(at),
  src,
  title: assetId,
  text,
});

describe("text", () => {
  it("画像の印・URL・区切り線を落とし、宛名を ◯◯ にする", () => {
    expect(cleanText("あ{{IMG:abc}}い https://x.jp/a ┈┈┈ %%%さん")).toBe("あ い     ◯◯さん");
  });
  it("月は JST で切る (UTC の 15 時以降は次の日)", () => {
    expect(jstMonth(new Date("2026-06-30T15:30:00Z"))).toBe("2026-07");
  });
  it("カタカナをひらがなにする", () => {
    expect(kataToHira("ニーナ占い")).toBe("にーな占い");
  });
  it("壊れた式と空に当たる式は null", () => {
    expect(compilePattern("(")).toBeNull();
    expect(compilePattern("a*")).toBeNull();
    expect(compilePattern("にぃ担|にい担")).not.toBeNull();
  });
  it("頻出度", () => {
    expect([1, 7, 15, 30, 100].map(frequencyLevel)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("countEntry", () => {
  it("重なった書き方は 1 回に数える", () => {
    expect(matchSpans("にぃたんにーたん", [/にぃたん/gu, /たん/gu])).toEqual([
      [0, 4],
      [6, 8],
    ]);
  });
  it("合計・出どころ・月 (JST)・はじめてを返す", () => {
    const docs = sortCorpus([
      doc("b", "2026-07-01T00:00:00Z", "おやすにぃ おやすにぃな", "talk"),
      doc("a", "2026-06-30T16:00:00Z", "きょうもおやすにぃ"),
    ]);
    const c = countEntry(["おやすにぃ"], docs);
    expect(c.total).toBe(3);
    expect(c.docCount).toBe(2);
    expect(c.bySource).toEqual({ blog: 1, talk: 2 });
    expect(c.monthly).toEqual({ "2026-07": 3 });
    expect(c.first?.assetId).toBe("a");
  });
  it("多い語は、はじめて + 新しいほうだけ残す", () => {
    const docs = Array.from({ length: MAX_OCCURRENCES + 5 }, (_, i) =>
      doc(`d${i}`, new Date(Date.UTC(2026, 0, 1) + i * 3600_000).toISOString(), "どめまして"),
    );
    const c = countEntry(["どめまして"], docs);
    expect(c.total).toBe(MAX_OCCURRENCES + 5);
    expect(c.occurrences).toHaveLength(MAX_OCCURRENCES);
    expect(c.occurrences[0].assetId).toBe("d0");
    expect(c.occurrences[1].assetId).toBe("d6");
  });
});

describe("findCandidates", () => {
  it("句読点で連なりを切る", () => {
    expect(runs("にど、めまして").map((r) => r.join(""))).toEqual(["にど", "めまして"]);
  });
  it("本人だけが使う語を出し、1 字長い語が回数を持つ短い語は落とす", () => {
    const nina = sortCorpus(
      [1, 2, 3, 4].map((m) => doc(`n${m}`, `2026-0${m}-10T03:00:00Z`, `${m}どめまして。今日もげんきです˘͈ᵕ˘͈`)),
    );
    const others = Array.from({ length: 20 }, (_, i) => ({ who: `m${i % 5}`, text: "今日もげんきです。はじめまして" }));
    const c = findCandidates(nina, others, { minRatio: 4 });
    const terms = c.map((x) => x.term);
    expect(terms).toContain("どめまして");
    expect(terms).not.toContain("めまして");
    expect(terms).not.toContain("げんきです");
    expect(terms.some((t) => t.includes("ᵕ"))).toBe(true);
    const d = c.find((x) => x.term === "どめまして")!;
    expect(d.count).toBe(4);
    expect(d.firstAssetId).toBe("n1");
    expect(d.examples).toHaveLength(3);
  });
});

describe("サロゲート", () => {
  it("抜き出しが絵文字を半分で切らない", async () => {
    const { snippet, cleanText } = await import("./text");
    const text = "🩰".repeat(20) + "どめまして" + "🩰".repeat(20);
    for (const around of [3, 4, 5, 30]) {
      const s = snippet(text, 40, 45, around);
      expect(() => JSON.parse(JSON.stringify(s))).not.toThrow();
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)).toBe(false);
    }
    expect(cleanText("a\uD83Db")).toBe("ab");
  });
});

describe("字幕の使用例", () => {
  it("語を含む行と前後の行を秒つきで返す", async () => {
    const { captionHits, captionExampleText } = await import("./captions");
    const segs = [
      { s: 10.4, e: 12, t: "はい では自己紹介を" },
      { s: 12.2, e: 14, t: "じゃあいきます どめまして〜" },
      { s: 14.5, e: 16, t: "坂井新奈です" },
    ];
    const hits = captionHits(segs, "どめまして");
    expect(hits).toEqual([{ sec: 12, line: "じゃあいきます どめまして〜", before: "はい では自己紹介を", after: "坂井新奈です" }]);
    expect(captionExampleText(hits[0])).toBe("はい では自己紹介を じゃあいきます どめまして〜 坂井新奈です");
    expect(captionHits(segs, " ")).toEqual([]);
  });
});
