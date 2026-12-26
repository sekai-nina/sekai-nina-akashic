import { describe, expect, it } from "vitest";
import { autoPlaceCards, placeCardInsert, type CardPlace } from "./place-cards";

let n = 0;
const place = (name: string, over: Partial<CardPlace> = {}): CardPlace => ({
  name, placeId: null, lat: 35, lng: 139, address: null, googleMapsUrl: `https://maps.app.goo.gl/${++n}`, ...over,
});
const GYOZA = place("宇都宮みんみん 本店");
const FILM = place("109シネマズ港北");
/** 行き先を短く (章なら「見出し」) */
const where = (body: string, places: CardPlace[], skip?: string[]) =>
  autoPlaceCards(body, places, skip).plan.map((p) => (p.where === "chapter" ? `「${p.heading}」` : p.where));
/** 章 → その中のカードの名前 */
const cardsIn = (body: string) =>
  Object.fromEntries(
    body.split(/^## /m).slice(1).map((c) => [c.split("\n")[0], [...c.matchAll(/^title: "(.+)"$/gm)].map((m) => m[1])]),
  );

describe("場所の話が出る章の下に入れる", () => {
  const body = "二人で出かけた。\n\n## 映画\n\n- 109シネマズ港北で観た^[1]\n\n## 餃子\n\n- 宇都宮みんみんで食べた^[2]\n\n## 関連メディア\n\n- [x](https://x)\n";

  it("章ごとに、その店のカードだけが最後に付く", () => {
    const r = autoPlaceCards(body, [GYOZA, FILM]);
    expect(cardsIn(r.body)).toEqual({ 映画: ["109シネマズ港北"], 餃子: ["宇都宮みんみん 本店"] });
    expect(r.body).toContain("- 109シネマズ港北で観た^[1]\n\n```cardlink\n");
    expect(r.plan.map((p) => p.no)).toEqual([1, 2]);
  });

  it("見出しに名前があれば、ほかの章に名前が出ていてもその章", () => {
    expect(where("## きっかけ\n\n- 宇都宮みんみんに誘われた\n\n## 宇都宮みんみん\n\n- 食べた", [GYOZA])).toEqual(["「宇都宮みんみん」"]);
  });

  it("章の無い本文は最後。補足より前", () => {
    expect(where("餃子を食べた", [GYOZA])).toEqual(["end"]);
    expect(autoPlaceCards("餃子を食べた\n\n## 補足\n\n- 覚え書き", [GYOZA]).body).toMatch(/^餃子を食べた\n\n```cardlink[\s\S]+```\n\n## 補足/);
  });
});

describe("間違った章に入れない", () => {
  it.each([
    ["どの章にも出ない", "## 映画\n\n- 観た\n\n## 帰り道\n\n- 歩いた", GYOZA],
    ["章が 1 つでも、その場所の話でない", "## 映画\n\n- 観た", GYOZA],
    ["2 つの章に出る", "## 昼\n\n- 宇都宮みんみんへ行く話をした\n\n## 夜\n\n- 宇都宮みんみんで食べた", GYOZA],
    ["冒頭の文だけに出る", "宇都宮みんみんへ行った。\n\n## 映画\n\n- 観た", GYOZA],
    ["長い名前の一部", "## 泊まり\n\n- みんみんランドホテルに泊まった", place("みんみんランド")],
    ["同じ名前の駅", "## 待ち合わせ\n\n- 新宿御苑前駅で集合", place("新宿御苑")],
    ["建物の名前だけ", "## 買い物\n\n- ルミネエストを歩いた", place("ルミネエスト パンケーキ屋")],
    ["URL の中だけ", "## 映画\n\n- [x](https://example.com/minmin)", place("minmin")],
  ])("%s → 「場所」の章", (_label, body, p) => {
    const r = autoPlaceCards(body, [p]);
    expect(r.plan[0].where).toBe("own");
    expect(cardsIn(r.body).場所).toEqual([p.name]);
    expect(r.body.startsWith(body)).toBe(true);
  });

  it("名前が別の場所の名前を含むとき、長い方の話を短い方の話にしない", () => {
    const places = [place("鵬天閣"), place("鵬天閣 新館")];
    expect(where("## 新館\n\n- 鵬天閣 新館で食べた\n\n## 別の日\n\n- 鵬天閣で食べた", places)).toEqual(["「別の日」", "「新館」"]);
  });

  it("支店名を落とした名前が 2 つの場所に当てはまれば、使わない", () => {
    expect(where("## 昼\n\n- みんみん亭で食べた", [place("みんみん亭 本店"), place("みんみん亭 別館")])).toEqual(["own", "own"]);
  });

  it("「〜店」は、住所にある地名のときだけ落とす", () => {
    const body = "## 昼\n\n- まるまる食堂で食べた\n\n## 夜\n\n- 帰った";
    expect(where(body, [place("まるまる食堂 渋谷店", { address: "東京都渋谷区1-1" })])).toEqual(["「昼」"]);
    expect(where(body, [place("まるまる食堂 喫茶店")])).toEqual(["own"]);
  });

  it("「場所」の章を自分で書いていれば、そこに足す", () => {
    const r = autoPlaceCards("## 映画\n\n- 観た\n\n## 場所\n\n- 都内\n", [GYOZA, FILM]);
    expect(r.body.match(/^## 場所$/gm)).toHaveLength(1);
    expect(cardsIn(r.body).場所).toEqual(["宇都宮みんみん 本店", "109シネマズ港北"]);
  });
});

describe("二重に入れない・入れないもの", () => {
  const url = GYOZA.googleMapsUrl!;
  it.each([
    ["印", "## 映画\n\n- 観た\n\n{{場所:1}}\n\n## 餃子\n\n- 宇都宮みんみん 本店"],
    ["同じ URL のカード", `## 餃子\n\n\`\`\`cardlink\nurl: ${url}\ntitle: "別の題"\n\`\`\``],
    ["同じ名前のカード", '## 餃子\n\n```cardlink\nurl: https://maps.google.com/?cid=1\ntitle: "宇都宮みんみん 本店"\n```'],
    ["地図へのリンク", `## 餃子\n\n- [宇都宮みんみん](${url})`],
  ])("本文に%sがあれば足さない", (_label, body) => {
    const r = autoPlaceCards(body, [GYOZA]);
    expect(r.plan[0].where).toBe("body");
    expect(r.body.match(/```cardlink/g)?.length ?? 0).toBe(body.includes("- [宇都宮") ? 0 : 1);
  });

  it("印を置いた行が、自動の置き場所より優先される", () => {
    expect(cardsIn(autoPlaceCards("## 映画\n\n- 観た\n\n{{場所:1}}\n\n## 餃子\n\n- 宇都宮みんみん", [GYOZA]).body)).toEqual({ 映画: ["宇都宮みんみん 本店"], 餃子: [] });
  });

  it("外した場所・地図の埋め込みがある本文・地図を開けない場所には入れない", () => {
    const body = "## 餃子\n\n- 宇都宮みんみん";
    expect(where(body, [GYOZA], [GYOZA.name])).toEqual(["skip"]);
    const map = `${body}\n\n<iframe src="https://www.google.com/maps/embed?pb=1"></iframe>`;
    expect(where(map, [GYOZA])).toEqual(["map"]);
    const none = place("宇都宮みんみん", { lat: null, lng: null, googleMapsUrl: null });
    expect(autoPlaceCards(body, [none])).toEqual({ body, plan: [{ name: none.name, no: null, where: "none" }] });
    expect(where(body, [{ ...none, address: "栃木県宇都宮市" }])).toEqual(["「餃子」"]);
  });

  it("もう一度通しても増えない", () => {
    const once = autoPlaceCards("## 映画\n\n- 観た", [GYOZA, FILM]).body;
    expect(autoPlaceCards(once, [GYOZA, FILM]).body).toBe(once);
  });
});

it("座標が同じ 2 つの店 (同じ建物) は、どちらも入れる", () => {
  const [a, b] = ["一階の店", "二階の店"].map((x) => place(x, { googleMapsUrl: null }));
  expect(where("## 昼\n\n- 一階の店\n\n## 夜\n\n- 二階の店", [a, b])).toEqual(["「昼」", "「夜」"]);
});

it("1 つだけ足すとき、{{場所:K}} の番号は企画の並びのまま", () => {
  const body = "## 餃子\n\n{{場所:1}}\n\n## 映画\n\n- 109シネマズ港北で観た";
  const r = placeCardInsert(body, [GYOZA], FILM);
  expect(r.plan).toMatchObject({ name: FILM.name, where: "chapter", heading: "映画" });
  expect(r.insert).toMatchObject({ anchor: "- 109シネマズ港北で観た" });
  expect(placeCardInsert(body, [GYOZA], GYOZA)).toMatchObject({ plan: { where: "body" }, insert: null });
});
