import { describe, expect, it } from "vitest";
import { layoutSenses, literalSpellings, lookupWords, mergeSenses, readSenses, senseMark } from "./senses";
import { escapeRegExp } from "./text";

const examples = [
  { text: "い", senseId: null },
  { text: "ろ", senseId: "b" },
  { text: "は", senseId: "supplement" },
  { text: "に", senseId: "消えた" },
];
const layout = (e: Partial<Parameters<typeof layoutSenses>[0]>) => {
  const l = layoutSenses({ meaning: "いち", moreSenses: [], supplement: "", ...e }, examples, (x) => x.senseId);
  const texts = (s: { text: string; examples: typeof examples }) => [s.text, s.examples.map((x) => x.text).join("")];
  return { senses: l.senses.map(texts), supplement: l.supplement && texts(l.supplement) };
};

describe("layoutSenses", () => {
  it("①は意味。使用例は付けた先に分かれ、先の無いものは①に付く", () => {
    expect(layout({ moreSenses: [{ id: "b", text: "に" }], supplement: "補" })).toEqual({ senses: [["いち", "いに"], ["に", "ろ"]], supplement: ["補", "は"] });
  });
  it("語釈を足していない項目は 1 つの語釈に全部の使用例", () => {
    expect(layout({})).toEqual({ senses: [["いち", "いろはに"]], supplement: null });
  });
  it("意味が空なら語釈は空の配列。補説に使用例を分けない (二重に出さない)", () => {
    expect(layout({ meaning: " ", supplement: "補" })).toEqual({ senses: [], supplement: ["補", ""] });
  });
});

describe("literalSpellings", () => {
  it("ふつうの文字の書き方だけを、| で分けて出す", () => {
    expect(literalSpellings("ニータン|にぃたん|にーたん")).toEqual(["ニータン", "にぃたん", "にーたん"]);
    expect(literalSpellings(escapeRegExp("(笑)"))).toEqual(["(笑)"]);
    expect(literalSpellings(escapeRegExp("˘͈ᵕ˘͈"))).toEqual(["˘͈ᵕ˘͈"]);
  });
  it("式は出さない", () => {
    for (const p of ["ぽ+わ", ".どめまして", "\\d+どめまして", "(?:に|さん)どめまして", "[にさ]どめ"]) expect(literalSpellings(p), p).toEqual([]);
    expect(literalSpellings("ぽ+わ|ぽわ")).toEqual(["ぽわ"]);
  });
});

it("lookupWords: 数える書き方と検索だけの言葉。見出し語と重なりは出さない", () => {
  expect(lookupWords({ headword: "◯どめまして", patterns: ["◯どめまして", "どめまして"], aliases: ["にどめまして", "どめまして"] })).toEqual(["どめまして", "にどめまして"]);
});

it("readSenses・senseMark", () => {
  expect(readSenses([{ id: "a", text: "x", ほか: 1 }, { id: 1 }, null])).toEqual([{ id: "a", text: "x" }]);
  expect(readSenses(null)).toEqual([]);
  expect([1, 2, 20, 21].map(senseMark)).toEqual(["①", "②", "⑳", "(21)"]);
});

it("mergeSenses: 書きかけと、外で保存された変更の両方を残す", () => {
  const [a, b, c, n] = [{ id: "a", text: "a" }, { id: "b", text: "b" }, { id: "c", text: "c" }, { id: "n", text: "n" }];
  const a2 = { id: "a", text: "a 書きかけ" };
  expect(mergeSenses([a], [a, c], [a2, n])).toEqual([a2, c, n]);
  // 外で直した b は新しい値、人が消した a は消えたまま、外で消えた c も消える
  expect(mergeSenses([a, b, c], [a, { id: "b", text: "b2" }], [b, c])).toEqual([{ id: "b", text: "b2" }]);
});
