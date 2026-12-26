import { describe, expect, it } from "vitest";
import { isLeftover, mentions, namesTitle, nothingPointed, placeNames, pointsAsset, pointsBack, pointsTarget, saidUrl } from "./picked";

const BLOG = "坂井新奈ブログ「いろいろと」";

describe("頼んだ人が指した素材か", () => {
  const p = nothingPointed();
  it.each([
    "この素材につないで", "水族館を登録して、これにつないで", "このブログの場所を登録して", "さっきの写真に写っている店を聖地にして",
    "登録して餃子のブログにも紐づけて", "「いろいろと」の店を登録して",
  ])("指している: %s", (t) => expect(pointsAsset(p, t, "a", BLOG)).toBe(true));
  it.each([
    "稚内市のノシャップ寒流水族館を登録して記事に追加して", "この場所を登録して", "坂井新奈が行った水族館を登録して",
    "水族館を登録して、この企画の素材に追加して", "写真の聖地を企画につないで", "さっき登録した聖地を入れて",
  ])("指していない: %s", (t) => expect(pointsAsset(p, t, "a", BLOG)).toBe(false));
  it("開いている・選んだ素材は、言わなくてもよい", () => expect(pointsAsset({ ...p, assets: new Set(["a"]) }, "水族館を登録して", "a", BLOG)).toBe(true));
});

describe("その場所の名前が出ているか", () => {
  const NAME = "稚内市立ノシャップ寒流水族館";
  it.each([
    ["ノシャップ寒流 水族館に行きました", NAME, null, true],
    ["近くの水族館に行きました", NAME, "水族館", false],
    ["先輩と餃子を食べました", NAME, "稚内 ノシャップ寒流水族館", false],
    ["カフェみなとでお茶をしました", "カフェみなと 江ノ島店", null, true],
    ["ｽｶｲｱﾘｰﾅで滑りました", "スカイアリーナ", null, true],
    ["押上を歩きました", "スカイアリーナ", "押上 スカイアリーナ", false],
  ])("%s / %s", (text, name, query, ok) => expect(mentions(text, placeNames(name, query))).toBe(ok));
});

describe("前の話のもの", () => {
  const a = { title: "x" };
  const p = { ...nothingPointed(), shown: new Map([["a", a]]) };
  it("見直したら、前の話のものではない", () => {
    expect(isLeftover(p, "a", a)).toBe(true);
    expect(isLeftover(p, "a", { title: "x" })).toBe(false);
    expect(isLeftover({ ...p, listed: new Set(["a"]) }, "a", a)).toBe(false);
  });
  it.each([["さっきのブログを入れて", true], ["それも入れて", true], ["2番目を入れて", true], ["黒板の写真を 1 枚探して、この企画の素材に追加して", false], ["坂井新奈の猫のブログを入れて", false]])("%s", (t, ok) =>
    expect(pointsBack(t, BLOG)).toBe(ok));
});

describe("入れる先の企画・記事", () => {
  const p = { ...nothingPointed(), dossiers: new Set(["here"]) };
  it.each([["この企画に入れて", false], ["企画につないで", false], ["クリスマスの企画に入れて", true], ["さっきの企画に入れて", true], ["新しい企画を作って入れて", true]])("%s", (t, ok) =>
    expect(pointsTarget(p, t, "dossiers", "other", "大田美月とクリスマスマーケット")).toBe(ok));
  it("開いている企画と、何も開いていないとき", () => {
    expect(pointsTarget(p, "入れて", "dossiers", "here", "x")).toBe(true);
    expect(pointsTarget(nothingPointed(), "入れて", "dossiers", "other", "x")).toBe(true);
  });
  it("短い題名と、よくある言葉", () => {
    expect(namesTitle("冬の企画に入れて", "冬の企画", 2)).toBe(true);
    expect(namesTitle("坂井新奈のブログを入れて", BLOG)).toBe(false);
  });
});

describe("頼んだ人の書いた URL か", () => {
  it("後ろに日本語や括弧が続いてもよい。途中で切った URL は違う", () => {
    for (const [said, url] of [["https://a.com/xを企画に足して", "https://a.com/x"], ["（https://a.com/A_(B)）を足して", "https://a.com/A_(B)"], ["(https://a.com/x) を", "https://a.com/x"], ["https://a.com/x?b=1", "https://a.com/x?b=1"]]) expect(saidUrl(said, url), said).toBe(true);
    for (const [said, url] of [["https://a.com/xを足して", "https://a.com"], ["https://a.com/x?b=1 を", "https://a.com/x"], ["この店を足して", "https://a.com"]]) expect(saidUrl(said, url), said).toBe(false);
  });
});
