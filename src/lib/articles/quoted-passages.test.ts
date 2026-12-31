import { describe, expect, it } from "vitest";
import { articleQuotes, locateQuote, quoteHaystack } from "./quoted-passages";

const BLOG = [
  "見本の町に着きました！",
  "",
  "朝から雨だったのに、駅を出たら晴れていて",
  "とてもうれしかったです〜",
  "",
  "{{IMG:abc123}}お昼は「きのこのスープ」を選びました。",
  "体があたたまって、午後もたくさん歩けそうです🍄",
  "",
  "帰りの電車では、窓の外をずっと見ていました…",
  "また来年も同じ道を歩きたいです",
].join("\n");
const hay = quoteHaystack(BLOG);
const found = (quote: string, content = BLOG) => locateQuote(quote, content === BLOG ? hay : quoteHaystack(content)).map((r) => content.slice(r.start, r.end));

describe("articleQuotes", () => {
  it("引用ブロックごとに、記法を外した言葉を返す", () => {
    const body = "紹介する。\n\n>{q}**ひとつ目**の言葉  \n>\n> 続き^[2]{/q}\n\n地の文\n\n>ふたつ目{br/}の言葉";
    expect(articleQuotes(body)).toEqual([
      { text: "ひとつ目の言葉\n\n続き", nos: [2], callout: false },
      { text: "ふたつ目の言葉", nos: [], callout: false },
    ]);
  });
  it("すぐ下の行に付いた脚注も、その引用の番号にする", () => {
    expect(articleQuotes("> 言葉\n*引用: [見本](https://example.com)*^[3]")[0].nos).toEqual([3]);
    expect(articleQuotes("> 言葉\n\n別の話。^[3]")[0].nos).toEqual([]);
  });
  it("折りたたみは見出しを除き、囲みとして返す。日本語の <見出し> は残す", () => {
    expect(articleQuotes("> [!toggle] 1. 見出し^[1]\n> <今日の見本>  \n> 中の言葉")).toEqual([
      { text: "<今日の見本>\n中の言葉", nos: [1], callout: true },
    ]);
  });
  it("引用の中の出典の行は落とす。CRLF でも同じ", () => {
    expect(articleQuotes("> 言葉\r\n>\r\n> 引用：[見本](https://example.com)\r\n")[0].text).toBe("言葉");
  });
});

describe("locateQuote", () => {
  it("改行・空白・画像・全角半角・波ダッシュの違いを吸収する", () => {
    expect(found("朝から雨だったのに、\n駅を出たら晴れていて\n\nとてもうれしかったです~")).toEqual(["朝から雨だったのに、駅を出たら晴れていて\nとてもうれしかったです〜"]);
    expect(found("見本の町に着きました!")).toEqual(["見本の町に着きました！"]);
  });
  it("濁点が分かれている字も同じとみなし、位置がずれない", () => {
    expect(found("ガラスの皿とガラスの箱", "前。カ\u3099ラスの皿とガラスの箱。後")).toEqual(["カ\u3099ラスの皿とガラスの箱"]);
  });
  it("途中を省いた引用は、分けて当てる", () => {
    expect(found("朝から雨だったのに、駅を出たら晴れていて（中略）また来年も同じ道を歩きたいです")).toEqual(["朝から雨だったのに、駅を出たら晴れていて", "また来年も同じ道を歩きたいです"]);
    expect(found("朝から雨だったのに、駅を出たら晴れていて…また来年も同じ道を歩きたいです")).toHaveLength(2);
  });
  it("印を書かずに行を抜いた引用も、分けて当てる", () => {
    expect(found("朝から雨だったのに、駅を出たら晴れていて\nまた来年も同じ道を歩きたいです")).toEqual(["朝から雨だったのに、駅を出たら晴れていて", "また来年も同じ道を歩きたいです"]);
  });
  it("写したときの数字の違いは、前後が同じならつなぐ", () => {
    expect(found("体が温まって、午後も沢山歩けそうです")).toEqual([]);
    expect(found("朝から雨だったのに、駅を出たら晴れてて\nとてもうれしかったです〜")).toEqual(["朝から雨だったのに、駅を出たら晴れていて\nとてもうれしかったです〜"]);
  });
  it("似ているだけの文・一部だけ同じ文には当てない", () => {
    expect(found("夜から雪だったのに、駅を出たら星が見えて感動しました")).toEqual([]);
    expect(found("帰りの電車では、窓の外をずっと見て、友だちと次の旅行の話や晩ごはんの話をしながら笑っていました")).toEqual([]);
  });
  it("日付だけ違う定型文には当てず、打ち消しの違う所はつながない (同じ所まで)", () => {
    expect(found("2026年5月3日の集まりに来てくれた皆さんありがとうございました", "2026年6月7日の集まりに来てくれた皆さんありがとうございました")).toEqual([]);
    expect(found("この道の景色はとても好きです。", "この道の景色はとても好きじゃないです。")).toEqual(["この道の景色はとても好き"]);
  });
  it("書き出しが同じ文がいくつもあれば、いちばん長く続く所に当てる", () => {
    const twin = "きょうの集まりは本当に緊張しました。きょうの集まりは本当に楽しくて、たくさんの方と話せました。";
    expect(found("きょうの集まりは本当に楽しくて、沢山の方と話せました。", twin)).toEqual(["きょうの集まりは本当に楽しくて、たくさんの方と話せました。"]);
  });
  it("終わりの絵文字を途中で切らない", () => {
    expect(found("とてもうれしかった❤", "とてもうれしかった❤\ufe0fまた")).toEqual(["とてもうれしかった❤\ufe0f"]);
  });
  it("短い言葉は、まるごと 1 か所にだけあるときに当てる", () => {
    expect(found("ました")).toEqual([]);
    expect(found("午後もたくさん")).toEqual(["午後もたくさん"]);
    expect(found("ありがとう", "ありがとう。ありがとう。")).toEqual([]);
    expect(found("きょうも元気", "きょうも元気。あしたも。きょうも元気。")).toEqual([]);
  });
  it("長い言葉が 2 か所にあれば、両方に付ける", () => {
    const twice = "きょうも一日おつかれさまでした。中の話。きょうも一日おつかれさまでした。";
    expect(found("きょうも一日おつかれさまでした", twice)).toHaveLength(2);
  });
});
