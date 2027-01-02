import { describe, expect, it } from "vitest";
import { blogChanges, changesLabel, diffImages, diffText, eraCaption, eraLabel, imageIdsOf, versionTime } from "./blog-versions";

const body = (text: string, ...ids: string[]) => `${text}\n${ids.map((id) => `{{IMG:${id}}}\n`).join("")}`;
const v = (content: string, fetchedAt: string) => ({ content, fetchedAt });
const DAY1 = "2026-11-01T10:50:00.000Z";
const DAY2 = "2026-11-01T12:00:00.000Z";
const DAY3 = "2026-11-03T00:12:00.000Z";
const none = () => null;

const diff = (before: string[], after: string[]) => diffImages(body("文", ...before), body("文", ...after));

describe("写真の並びを比べる", () => {
  it("あいだに同じ文があれば、離れた所の差し替えは別々に数える", () => {
    const text = (a: string[], b: string[]) => `${body("はじめ", ...a)}${body("あいだの文", ...b)}おわり`;
    expect(diffImages(text(["a"], ["b", "c"]), text(["x"], ["y", "z", "w"])).swapped).toEqual([{ before: ["a"], after: ["x"] }, { before: ["b", "c"], after: ["y", "z", "w"] }]);
    // あいだの文も直されていたら、目印が無いのでまとめる
    expect(diffImages(text(["a"], ["b"]), text(["x"], ["y", "z"]).replace("あいだの文", "直した文")).swapped).toEqual([{ before: ["a", "b"], after: ["x", "y", "z"] }]);
  });
  it("同じ場所の同じ枚数は 1 枚ずつの差し替え", () => {
    expect(diff(["a", "b", "c"], ["x", "b", "y"])).toEqual({ swapped: [{ before: ["a"], after: ["x"] }, { before: ["c"], after: ["y"] }], added: [], removed: [] });
  });
  it("枚数が違えば、まとめて差し替え", () => {
    expect(diff(["a", "b", "c"], ["a", "x", "y", "z"]).swapped).toEqual([{ before: ["b", "c"], after: ["x", "y", "z"] }]);
  });
  it("足した・消した", () => {
    expect(diff(["a", "b"], ["a", "x", "b"])).toEqual({ swapped: [], added: ["x"], removed: [] });
    expect(diff(["a", "b", "c"], ["a", "c"])).toEqual({ swapped: [], added: [], removed: ["b"] });
  });
  it("並び替えだけなら変更なし。並び替えと差し替えが重なっても、動いただけの写真は数えない", () => {
    expect(diff(["a", "b", "c"], ["c", "a", "b"])).toEqual({ swapped: [], added: [], removed: [] });
    expect(diff(["a", "b", "c"], ["c", "a", "x"])).toEqual({ swapped: [], added: ["x"], removed: ["b"] });
  });
});

describe("本文を比べる", () => {
  it("写真の番号と空白だけの違いは直しではない", () => {
    expect(diffText(body("おはよう。\n\nまたね", "a"), body("おはよう。 またね", "b")).hunks).toEqual([]);
  });
  it("空白が増えた・減っただけの所は出さない", () => {
    expect(diffText("今日は寒い。明日は晴れ", "今日は寒い。\n明日は晴れ").hunks).toEqual([]);
    expect(diffText(`前の文{{IMG:a}}後の文${"あ".repeat(40)}終わり`, `前の文後の文${"あ".repeat(40)}終わりだよ`).hunks).toHaveLength(1);
  });
  it("前後の文で絵文字を半分に切らない", () => {
    const { hunks } = diffText(`${"🍙".repeat(20)}a`, `${"🍙".repeat(20)}b`);
    expect(hunks[0][0].text).toBe(`…${"🍙".repeat(12)}`);
  });
  it("直した所の前後を少しだけ付ける", () => {
    const { hunks } = diffText(`${"あ".repeat(30)}今日は寒かったね${"い".repeat(30)}`, `${"あ".repeat(30)}今日はとても寒かったね${"い".repeat(30)}`);
    expect(hunks).toEqual([[{ kind: "same", text: `…${"あ".repeat(9)}今日は` }, { kind: "ins", text: "とても" }, { kind: "same", text: `寒かったね${"い".repeat(7)}…` }]]);
  });
  it("離れた直しは別の行に、多すぎる直しは数だけ", () => {
    const long = (mark: string) => Array.from({ length: 15 }, (_, i) => `${"文".repeat(30)}${i % 2 ? mark : "同"}`).join("");
    expect(diffText(long("前"), long("後")).hunks).toHaveLength(7);
    const many = (mark: string) => Array.from({ length: 20 }, () => `${"文".repeat(30)}${mark}`).join("");
    expect(diffText(many("前"), many("後"))).toMatchObject({ hunks: { length: 12 }, more: 8 });
  });
});

describe("変更の履歴", () => {
  it("版が 1 つ・空白だけの版なら何も出さない", () => {
    expect(blogChanges([v(body("文", "a"), DAY1)], none, DAY1)).toBeNull();
    expect(blogChanges([v("文 です", DAY1), v("文\nです", DAY2)], none, DAY1)).toBeNull();
  });
  it("差し替えに、公式の日時と公開時の写真を付ける", () => {
    const c = blogChanges([v(body("文", "a", "b"), DAY1), v(body("文", "x", "b"), DAY2)], (id) => (id === "x" ? "2026-11-01T11:47:00.000Z" : null), "2026-11-01T10:49:00.000Z")!;
    expect(c).toMatchObject({ photos: 1, text: false, first: { images: 2, atPublish: true } });
    expect(c.swaps).toHaveLength(1);
    expect(eraCaption(c.swaps[0].now, "2026-11-01", true)).toBe("11月1日 20:47 に差し替え");
    expect(eraCaption(c.swaps[0].past[0], "2026-11-01", true)).toBe("11月1日 19:50 に保存。公開時の写真");
    expect([0, 1].map((i) => eraLabel(c.swaps[0], i))).toEqual(["今の写真", "前の写真"]);
    expect(changesLabel(c)).toBe("公開後に変更：写真 1 枚");
  });
  it("枚数の違う差し替えは、ボタンに枚数を出す", () => {
    const c = blogChanges([v(body("文", "a", "b"), DAY1), v(body("文", "x", "y", "z"), DAY2)], none, null)!;
    expect([0, 1].map((i) => eraLabel(c.swaps[0], i))).toEqual(["今の写真 3 枚", "前の写真 2 枚"]);
    expect(c.photos).toBe(3);
    expect(eraCaption(c.swaps[0].now, "2026-11-01", false)).toBe("11月1日 21:00 に気付いた差し替え");
  });
  it("2 回替わった写真は、前・2 つ前と並ぶ。元に戻ったら同じ写真は 2 度出さない", () => {
    const twice = blogChanges([v(body("文", "a"), DAY1), v(body("文", "b"), DAY2), v(body("文", "c"), DAY3)], none, null)!;
    expect(twice.swaps[0].past.map((p) => [p.ids, p.first])).toEqual([[["b"], false], [["a"], true]]);
    expect(eraLabel(twice.swaps[0], 2)).toBe("2 つ前の写真");
    const back = blogChanges([v(body("文", "a"), DAY1), v(body("文", "b"), DAY2), v(body("文", "a"), DAY3)], none, null)!;
    expect(back.swaps[0].past.map((p) => p.ids)).toEqual([["b"]]);
  });
  const chain = (...all: string[][]) => blogChanges(all.map((ids, i) => v(body("文", ...ids), `2026-11-0${i + 1}T10:50:00.000Z`)), none, null)!.swaps.map((s) => [s.now.ids, ...s.past.map((p) => p.ids)]);
  it("行き来しても、同じ写真は 1 度だけ", () => {
    expect(chain(["a"], ["b"], ["a"], ["b"])).toEqual([[["b"], ["a"]]]);
    expect(chain(["a"], ["b"], ["a"], ["c"])).toEqual([[["c"], ["a"], ["b"]]]);
  });
  it("まとめて替わった写真の一部がまた替わっても、残りの写真の「前」は残る", () => {
    expect(chain(["a", "b"], ["x", "y", "z"], ["w", "y", "z"])).toEqual([[["y", "z"], ["a", "b"]], [["w"], ["x"], ["a", "b"]]]);
    expect(chain(["a", "d"], ["x", "y", "d"], ["x", "z", "w", "q"])).toEqual([[["x"], ["a"]], [["z", "w", "q"], ["y", "d"], ["a"]]]);
  });
  it("あとから足した写真は、公開時の写真と言わない", () => {
    const c = blogChanges([v(body("文", "a"), DAY1), v(body("文", "a", "x"), DAY2), v(body("文", "a", "y"), DAY3)], none, DAY1)!;
    expect(eraCaption(c.swaps[0].past[0], "2026-11-01", true)).toBe("11月1日 21:00 に気付いた追加");
  });
  it("消えた写真は履歴にだけ出る。差し替えたあとで消えた場所には切り替えを出さない", () => {
    const c = blogChanges([v(body("文", "a", "b"), DAY1), v(body("文", "x", "b"), DAY2), v(body("文を直した", "b"), DAY3)], none, null)!;
    expect(c.swaps).toEqual([]);
    expect(c.events.map((e) => [e.removed, e.swapped.length])).toEqual([[["x"], 0], [[], 1]]);
    expect(changesLabel(c)).toBe("公開後に変更：写真 2 枚・本文");
  });
});

it("年はブログの年と違うときだけ出す。番号は出てくる順", () => {
  expect(versionTime("2027-01-01T20:05:00.000Z", "2026-12-31")).toBe("2027年1月2日 5:05");
  expect(versionTime("2027-01-01T15:00:00.000Z", "2027-01-01")).toBe("1月2日 0:00");
  expect(imageIdsOf(body("文", "b", "a", "b"))).toEqual(["b", "a"]);
});
