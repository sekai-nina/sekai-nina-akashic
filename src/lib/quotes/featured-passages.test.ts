import { describe, expect, it } from "vitest";
import {
  addSelection,
  cardText,
  countSiteQuotes,
  listQuotePassages,
  moveEdge,
  normalizeRange,
  removeSelection,
  sentenceRanges,
  setPassageSelections,
  type TextRange,
} from "./featured-passages";

// テンプレート (quote-blog.ts) が書く形: リード + 抜粋ごとの引用ブロック
const TEMPLATE_BODY = ["坂井新奈ブログでの名言を紹介する。", "", "> 一行目", "> 二行目", "", "> 別の抜粋", ""].join("\n");

// 既存記事の形: `>` の直後に空白なし、ブロックの途中から手で付けた {q}
const MANUAL_BODY = ["坂井新奈ブログでの名言を紹介する。", "", ">前置き、", ">{q}選んだ一節", ">続き{/q}", "", ">次のブロック"].join("\n");

/** サイトの `extractQuotes` と同じ拾い方 (1 組 = 1 枚のカード) */
const siteCards = (body: string) =>
  [...body.replace(/^>\s?/gm, "").matchAll(/\{q(?:\s+id=["']([^"']+)["'])?\}([\s\S]*?)\{\/q\}/g)].map((m) => m[2].trim()).filter(Boolean);
/** マーカーを除いた本文。どう選んでも変わらない */
const plain = (body: string) => body.replace(/\{q(?:\s+id=["'][^"']+["'])?\}|\{\/q\}/g, "");

const passage = (body: string, index = 0) => listQuotePassages(body)[index];
/** 言葉の範囲 (見える文字の中で) */
const at = (body: string, words: string, index = 0): TextRange => {
  const start = passage(body, index).text.indexOf(words);
  if (start < 0) throw new Error(`無い: ${words}`);
  return { start, end: start + words.length };
};
const set = (body: string, next: TextRange[], index = 0) => setPassageSelections(body, index, next, passage(body, index));
const pick = (body: string, words: string, index = 0) => set(body, addSelection(passage(body, index).selections, at(body, words, index)), index)!;
const words = (body: string, index = 0) => passage(body, index).selections.map((s) => passage(body, index).text.slice(s.start, s.end));

describe("listQuotePassages", () => {
  it("引用の段落を区切る", () => {
    const ps = listQuotePassages(TEMPLATE_BODY);
    expect(ps.map((p) => p.text)).toEqual(["一行目\n二行目", "別の抜粋"]);
    expect(ps.every((p) => p.selections.length === 0)).toBe(true);
  });

  it("空行でブロックが切れ、手で付けた範囲を読む", () => {
    expect(listQuotePassages(MANUAL_BODY)).toHaveLength(2);
    expect(passage(MANUAL_BODY).text).toBe("前置き、\n選んだ一節\n続き");
    expect(words(MANUAL_BODY)).toEqual(["選んだ一節\n続き"]);
    expect(words(MANUAL_BODY, 1)).toEqual([]);
  });

  it("`>` だけの行ではブロックを切らない (抜粋の中の段落をまたぐ {q} を壊さない)", () => {
    const body = "> {q}一つ目\n> \n> 二つ目{/q}\n";
    expect(listQuotePassages(body)).toHaveLength(1);
    expect(passage(body)).toMatchObject({ unbalanced: false, text: "一つ目\n\n二つ目" });
    expect(set(body, [])).toBe("> 一つ目\n> \n> 二つ目\n");
  });

  it("CRLF の本文も読める", () => {
    expect(listQuotePassages("> 一\r\n> 二\r\n").map((p) => p.text)).toEqual(["一\n二"]);
  });

  it("マーカーの対応が崩れたブロックは unbalanced", () => {
    expect(passage(">a{/q}b{q}c").unbalanced).toBe(true);
    expect(passage(">{q}a{q}b{/q}{/q}").unbalanced).toBe(true);
    expect(listQuotePassages(">{q}一つ目\n\n>二つ目{/q}").map((p) => p.unbalanced)).toEqual([true, true]);
  });

  it("文字の無いブロックは選べない", () => {
    for (const body of ["> {q}{/q}", "> {br/}"]) {
      expect(normalizeRange(passage(body), { start: 0, end: 9 })).toBeNull();
      expect(sentenceRanges(passage(body))).toEqual([]);
    }
  });

  it("改行の調整のマーカーは見える文字に入れない", () => {
    const p = passage("> 前{nobr}まとまり{/nobr}、{br/}後ろ");
    expect(p.text).toBe("前まとまり、後ろ");
    expect(p.nobr).toEqual([{ start: 1, end: 5 }]);
  });
});

describe("setPassageSelections", () => {
  it("丸ごと載せて、外すと元の本文に戻る", () => {
    const on = set(TEMPLATE_BODY, [{ start: 0, end: passage(TEMPLATE_BODY).text.length }])!;
    expect(on).toContain("> {q}一行目\n> 二行目{/q}");
    expect(countSiteQuotes(on)).toBe(1);
    expect(set(on, [])).toBe(TEMPLATE_BODY);
  });

  it("文の途中だけを選ぶ", () => {
    const body = pick("> きょうは作り物の文を読む日です。", "作り物の文");
    expect(body).toBe("> きょうは{q}作り物の文{/q}を読む日です。");
  });

  it("行と空の引用行をまたいで選んでも、行頭の印と行末の空白 2 つを変えない", () => {
    const before = "はじめ\n\n>一行目です。  \n>\n>二行目です。  \n>三行目です。\n\nおわり\n";
    const body = pick(before, "目です。  \n\n二行目");
    expect(body).toBe("はじめ\n\n>一行{q}目です。  \n>\n>二行目{/q}です。  \n>三行目です。\n\nおわり\n");
    expect(plain(body)).toBe(before);
  });

  it("絵文字の途中で切らない", () => {
    const body = "> 元気👨‍👩‍👧です👍🏽🇯🇵！";
    const p = passage(body);
    const family = at(body, "👨‍👩‍👧");
    expect(normalizeRange(p, { start: 0, end: family.start + 1 })).toEqual({ start: 0, end: family.end });
    expect(normalizeRange(p, { start: family.end - 1, end: p.text.length })).toEqual({ start: family.start, end: p.text.length });
    const thumb = at(body, "👍🏽");
    expect(words(set(body, [{ start: thumb.start + 2, end: thumb.end }])!)).toEqual(["👍🏽"]);
  });

  it("前後の空白と改行は選択に入れない。空白だけなら選べない", () => {
    const body = "> 一行目  \n> \n>  二行目";
    expect(normalizeRange(passage(body), { start: 3, end: passage(body).text.length })).toEqual(at(body, "二行目"));
    expect(normalizeRange(passage(body), { start: 3, end: 7 })).toBeNull();
    expect(set(body, [{ start: 3, end: 7 }])).toBeNull();
  });

  it("離れた所を 2 つ選ぶと、サイトでは別のカードになる", () => {
    const body = pick(pick("> 一つ目。二つ目。三つ目。", "三つ目。"), "一つ目。");
    expect(body).toBe("> {q}一つ目。{/q}二つ目。{q}三つ目。{/q}");
    expect(siteCards(body)).toEqual(["一つ目。", "三つ目。"]);
  });

  it("重なる選択は 1 つにまとめ、隣り合うだけならまとめない", () => {
    const one = pick("> 一つ目。二つ目。三つ目。", "一つ目。二つ");
    expect(words(pick(one, "つ目。三つ"))).toEqual(["一つ目。二つ目。三つ"]);
    expect(pick(pick("> 一つ目。二つ目。", "一つ目。"), "二つ目。")).toBe("> {q}一つ目。{/q}{q}二つ目。{/q}");
  });

  it("1 つだけ外す・範囲を直す。ほかの選択と、その id は変えない", () => {
    const body = '> {q id="a"}一つ目。{/q}二つ目。{q id="b"}三つ目。{/q}';
    expect(set(body, removeSelection(passage(body).selections, at(body, "一つ目。")))).toBe('> 一つ目。二つ目。{q id="b"}三つ目。{/q}');
    const shrunk = addSelection(passage(body).selections, at(body, "一つ目"), at(body, "一つ目。"));
    expect(set(body, shrunk)).toBe('> {q id="a"}一つ目{/q}。二つ目。{q id="b"}三つ目。{/q}');
  });

  it("1 つを 2 つに分けても、同じ id を 2 つ作らない", () => {
    const body = '> {q id="a"}一つ目。二つ目。{/q}';
    expect(set(body, [at(body, "一つ目"), at(body, "二つ目")])).toBe('> {q id="a"}一つ目{/q}。{q}二つ目{/q}。');
  });

  it("改行の調整の組を途中で切らず、外側に付ける", () => {
    const body = "> 前{nobr}まとまり{/nobr}、{br/}後ろ";
    expect(pick(body, "まり、")).toBe("> 前{q}{nobr}まとまり{/nobr}、{/q}{br/}後ろ");
    expect(pick(body, "まと")).toBe("> 前{q}{nobr}まとまり{/nobr}{/q}、{br/}後ろ");
    expect(pick(body, "後ろ")).toBe("> 前{nobr}まとまり{/nobr}、{br/}{q}後ろ{/q}");
  });

  it("ほかのブロックと地の文は変えない", () => {
    const body = pick(MANUAL_BODY, "ブロック", 1);
    expect(body).toBe(MANUAL_BODY.replace("次のブロック", "次の{q}ブロック{/q}"));
  });

  it("画面に出したものと食い違えば null (本文が変わった・別の画面で選び直した)", () => {
    const p = passage(TEMPLATE_BODY);
    const next = [at(TEMPLATE_BODY, "一行目")];
    expect(setPassageSelections(TEMPLATE_BODY, 0, next, { ...p, text: "別の抜粋" })).toBeNull();
    expect(setPassageSelections(TEMPLATE_BODY, 0, next, { ...p, selections: [{ start: 0, end: 1 }] })).toBeNull();
  });

  it("無いブロック・閉じていないブロック・重なる範囲は null", () => {
    expect(setPassageSelections(TEMPLATE_BODY, 5, [], passage(TEMPLATE_BODY))).toBeNull();
    expect(set(">{q}一つ目\n\n>二つ目{/q}", [])).toBeNull();
    expect(set(TEMPLATE_BODY, [{ start: 0, end: 3 }, { start: 2, end: 6 }])).toBeNull();
    expect(set(TEMPLATE_BODY, [{ start: 0, end: Number.NaN }])).toBeNull();
  });
});

describe("cardText", () => {
  it("サイトの名言集と同じ文になる (`>` だけの行は空行が詰まり、`> ` なら残る)", () => {
    const body = "> {q}一行目  \n>\n>\n> 二行目\n> \n> {nobr}三行目{/nobr}{/q}です\n\n>{q}別の{/q}ブロック";
    const mine = listQuotePassages(body).flatMap((p) => p.selections.map((s) => cardText(p, s)));
    expect(mine).toEqual(["一行目  \n二行目\n\n三行目", "別の"]);
    expect(mine).toEqual(siteCards(body.replace(/\{\/?nobr\}/g, "")));
  });
});

describe("sentenceRanges", () => {
  const split = (body: string) => sentenceRanges(passage(body)).map((r) => passage(body).text.slice(r.start, r.end));

  it("改行と文の終わりで切り、続く絵文字と閉じかっこは前の文に入れる", () => {
    expect(split("> 楽しい！！👍🏽 次の文です。\n> 句点の無い行\n> \n> 「やった！」")).toEqual(["楽しい！！👍🏽", "次の文です。", "句点の無い行", "「やった！」"]);
  });

  it("改行の調整の組が文をまたぐときは 1 つの文にする", () => {
    expect(split("> 一つ{nobr}目。二つ{/nobr}目。")).toEqual(["一つ目。二つ目。"]);
  });
});

describe("moveEdge", () => {
  const body = "> あ👨‍👩‍👧い  \n> \n> う{nobr}えお{/nobr}";
  const p = passage(body);
  const text = (r: TextRange) => p.text.slice(r.start, r.end);

  it("1 文字ずつ動き、絵文字は 1 文字・空白と改行は飛ばす・{nobr} はひとまとまり", () => {
    let r = at(body, "あ");
    const grown = [text(r)];
    for (let i = 0; i < 5; i++) grown.push(text((r = moveEdge(p, r, "end", 1))));
    expect(grown).toEqual(["あ", "あ👨‍👩‍👧", "あ👨‍👩‍👧い", "あ👨‍👩‍👧い  \n\nう", "あ👨‍👩‍👧い  \n\nうえお", "あ👨‍👩‍👧い  \n\nうえお"]);
    expect(text(moveEdge(p, r, "end", -1))).toBe("あ👨‍👩‍👧い  \n\nう");
    expect(text(moveEdge(p, r, "start", 1))).toBe("👨‍👩‍👧い  \n\nうえお");
  });

  it("最後の 1 文字は縮めても残る", () => {
    expect(moveEdge(p, at(body, "あ"), "end", -1)).toEqual(at(body, "あ"));
    expect(moveEdge(p, at(body, "あ"), "start", -1)).toEqual(at(body, "あ"));
  });
});

describe("countSiteQuotes", () => {
  it("サイトと同じく空の {q}{/q} を数えない", () => {
    expect(countSiteQuotes(MANUAL_BODY)).toBe(1);
    expect(countSiteQuotes(">{q} {/q}")).toBe(0);
  });
});
