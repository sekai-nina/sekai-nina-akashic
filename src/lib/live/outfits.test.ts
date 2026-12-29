import { describe, expect, it } from "vitest";
import { addDraftSongs, draftOutfitSongs, framesInOutfitOrder, groupByPerformance, outfitsForArticle, outfitsWithChangedSongs, performanceName, planOutfitLinks, setlistsForArticle, songsVersion, type OutfitSong } from "./outfits";

const D1 = "2026-07-15";
const D2 = "2026-07-16";
const frame = (outfitId: string | null, date: string, atMs: number, song: string, extra = {}) => ({ outfitId, date, atMs, song, unsure: false, rejected: false, ...extra });
const row = (outfitId: string | null, date: string, title: string, extra: Partial<OutfitSong> = {}): OutfitSong => ({ outfitId, date, label: "", title, unsure: false, ...extra });

describe("曲の下書き", () => {
  it("映った順に並び、同じ衣装に戻れる。MC と却下したコマは入らない", () => {
    const got = draftOutfitSongs(
      [frame("a", D1, 3, "曲1"), frame("b", D1, 5, "曲2"), frame("a", D1, 9, "曲3"), frame("a", D1, 1, "MC"), frame("b", D1, 7, "曲9", { rejected: true }), frame("b", D2, 2, "曲2")],
      []
    );
    expect(got.map((r) => [r.date, r.title, r.outfitId])).toEqual([[D1, "曲1", "a"], [D1, "曲2", "b"], [D1, "曲3", "a"], [D2, "曲2", "b"]]);
  });

  it("自信のないコマにしか無い曲だけ unsure", () => {
    const got = draftOutfitSongs([frame("a", D1, 1, "曲1", { unsure: true }), frame("a", D1, 2, "曲1"), frame("a", D1, 3, "曲2", { unsure: true })], []);
    expect(got.map((r) => r.unsure)).toEqual([false, true]);
  });

  it("セトリにあってコマの無い曲は、順番の合う所に「分からない曲」で入る。出ていない曲は入らない", () => {
    const setlist = [["曲0", true], ["曲1", true], ["曲X", true], ["曲Y", false], ["曲2", true], ["曲Z", true]].map(([title, participated]) => ({ title: title as string, participated: participated as boolean }));
    const got = draftOutfitSongs([frame("a", D1, 1, "曲1"), frame("b", D1, 2, "曲2")], [{ date: D1, label: "夜", setlist }]);
    expect(got.map((r) => `${r.title}:${r.outfitId}:${r.label}`)).toEqual(["曲0:null:夜", "曲1:a:夜", "曲X:null:夜", "曲2:b:夜", "曲Z:null:夜"]);
  });

  it("同じ日に 2 公演あれば、呼び分けは空のまま人に任せる", () => {
    const got = draftOutfitSongs([frame("a", D1, 1, "曲1")], [{ date: D1, label: "昼", setlist: [] }, { date: D1, label: "夜", setlist: [] }]);
    expect(got).toEqual([row("a", D1, "曲1")]);
  });
});

describe("コマの分け方を衣装に追わせる", () => {
  const f = (id: string, outfit: number, outfitId: string | null) => ({ id, outfit, outfitId });

  it("まとめると先の衣装に寄せ、分けると元の次に新しい衣装", () => {
    expect(planOutfitLinks([f("1", 1, "a"), f("2", 1, "b")], ["a", "b"], false)).toEqual({ absorb: [{ from: "b", into: "a" }], create: [], link: [{ outfitId: "a", frameIds: ["2"] }] });
    expect(planOutfitLinks([f("1", 1, "a"), f("2", 2, "a")], ["a"], false)).toEqual({ absorb: [], create: [{ frameIds: ["2"], after: "a" }], link: [] });
  });

  it("結び付いていないコマは、頼まれたときだけ新しい衣装になる", () => {
    const frames = [f("1", 1, "a"), f("2", 2, null)];
    expect(planOutfitLinks(frames, ["a"], false).create).toEqual([]);
    expect(planOutfitLinks(frames, ["a"], true).create).toEqual([{ frameIds: ["2"], after: null }]);
  });

  it("番号は着た順に合わせ、結び付いていないものは後ろへ。変わる分だけ返す", () => {
    expect(framesInOutfitOrder([f("1", 1, "a"), f("2", 2, "b"), f("3", 3, null)], ["b", "a"])).toEqual([{ outfit: 2, frameIds: ["1"] }, { outfit: 1, frameIds: ["2"] }]);
  });
});

describe("記事の設定欄", () => {
  const songs = [row("a", D1, "曲1"), row(null, D1, "曲2"), row("b", D1, "曲3"), row("a", D2, "曲4", { unsure: true, label: "昼" })];
  const outfit = (id: string, over = {}) => ({ id, name: "", note: "", image: `https://r2/${id}.png` as string | null, hidePicture: false, scene: "", songsChecked: true, ...over });

  it("絵を確定し曲を確かめた衣装だけ。番号は全体の着た順のまま", () => {
    expect(outfitsForArticle([outfit("a", { songsChecked: false }), outfit("b", { name: "白いドレス", note: "足元は未確認" })], songs)).toEqual({
      outfits: [{ id: "b", order: 2, name: "白いドレス", note: "足元は未確認", image: "https://r2/b.png", songs: [{ date: D1, order: 3, title: "曲3" }] }],
      outfit_unknown_songs: [{ date: D1, order: 2, title: "曲2" }],
    });
    expect(outfitsForArticle([outfit("a")], songs).outfits?.[0].songs).toEqual([{ date: D1, order: 1, title: "曲1" }, { date: D2, label: "昼", order: 4, title: "曲4", unsure: true }]);
  });

  it("絵を出さない衣装は、絵が無くても曲を確かめれば入る。絵の URL は渡さない。見出しは絵を出さないときだけ", () => {
    const got = outfitsForArticle([outfit("a", { scene: "本編" }), outfit("b", { image: null, hidePicture: true, scene: "アンコール" })], songs).outfits!;
    expect(got.map(({ songs: _, ...o }) => o)).toEqual([{ id: "a", order: 1, image: "https://r2/a.png" }, { id: "b", order: 2, picture: false, scene: "アンコール" }]);
    expect(outfitsForArticle([outfit("b", { hidePicture: true })], songs).outfits![0]).toEqual({ id: "b", order: 1, picture: false, songs: [{ date: D1, order: 3, title: "曲3" }] });
    expect(outfitsForArticle([outfit("b", { hidePicture: true, songsChecked: false })], songs)).toEqual({});
  });

  it("1 着も済んでいなければ何も足さない", () => {
    expect(outfitsForArticle([outfit("a", { image: null }), outfit("b", { songsChecked: false })], songs)).toEqual({});
  });
});

it("同じ日の公演は、公演の順 (「夜」が「昼」より前にならない)", () => {
  const rows = [row("a", D1, "夜の曲", { label: "夜" }), row("a", D1, "昼の曲", { label: "昼" })];
  expect(groupByPerformance(rows, [{ date: D1, label: "昼" }, { date: D1, label: "夜" }, { date: D2, label: "" }]).map((g) => g.label)).toEqual(["昼", "夜"]);
});

it("曲の組が変わった衣装だけを挙げる。並べ替えは変化と見ない", () => {
  const before = [row("a", D1, "曲1"), row("a", D1, "曲2"), row("b", D1, "曲3"), row("c", D1, "曲4")];
  expect(outfitsWithChangedSongs(before, [before[1], before[0], before[2], before[3]])).toEqual([]);
  expect(outfitsWithChangedSongs(before, [before[0], row("b", D1, "曲2"), before[2], row(null, D1, "曲4")]).sort()).toEqual(["a", "b", "c"]);
});

it("あとから足した衣装の曲は、「分からない曲」の行を埋める", () => {
  expect(addDraftSongs([row(null, D1, "曲 1"), row("a", D1, "曲2")], [row("b", D1, "曲1"), row("b", D2, "曲1")])).toEqual([row("b", D1, "曲 1"), row("a", D1, "曲2"), row("b", D2, "曲1")]);
});

it("公演ごとの並びと呼び名、版", () => {
  expect(groupByPerformance([row("a", D2, "x"), row("a", D1, "y"), row("a", D2, "z")]).map((g) => g.rows.map((r) => r.title))).toEqual([["y"], ["x", "z"]]);
  expect([performanceName({ date: D1, label: "" }), performanceName({ date: D1, label: "昼" })]).toEqual(["7/15", "7/15 昼"]);
  expect(songsVersion([{ id: "2", outfitId: null }, { id: "1", outfitId: "a" }])).toBe(songsVersion([{ id: "1", outfitId: "a" }, { id: "2", outfitId: null }]));
});

describe("公演ごとの全曲", () => {
  const item = (title: string, over = {}) => ({ title, section: "", participated: true, center: false, ...over });
  const show = (date: string, label: string, setlist: ReturnType<typeof item>[]) => ({ date, label, setlist });
  const all = new Set(["a", "b"]);

  it("衣装は、出た曲で、記事に出す衣装のときだけ付く。区分とセンターも、あるときだけ", () => {
    const songs = [row("a", D1, "曲1"), row("b", D1, "曲2", { unsure: true }), row(null, D1, "曲3"), row("c", D1, "曲4"), row("a", D1, "曲5")];
    const setlist = [item("曲1", { center: true }), item("曲2"), item("曲3"), item("曲4"), item("曲5", { participated: false }), item("曲6", { section: "アンコール" })];
    expect(setlistsForArticle([show(D1, "", setlist)], songs, all)).toEqual([[
      { title: "曲1", participated: true, center: true, outfit: "a" },
      { title: "曲2", participated: true, outfit: "b", outfit_unsure: true },
      { title: "曲3", participated: true },
      { title: "曲4", participated: true },
      { title: "曲5", participated: false },
      { title: "曲6", section: "アンコール", participated: true },
    ]]);
  });

  it("同じ曲を 2 回やった公演は、出てきた順に合わせる。数が合わなければ自信なし", () => {
    const twice = [show(D1, "", [item("曲1"), item("曲1", { section: "アンコール" })])];
    expect(setlistsForArticle(twice, [row("a", D1, "曲1"), row("b", D1, "曲1")], all)[0].map((s) => [s.outfit, s.outfit_unsure])).toEqual([["a", undefined], ["b", undefined]]);
    expect(setlistsForArticle(twice, [row("a", D1, "曲1")], all)[0].map((s) => [s.outfit, s.outfit_unsure])).toEqual([["a", true], [undefined, undefined]]);
  });

  it("同じ日に 2 公演あれば呼び分けも見る。1 公演なら、呼び分けが変わっていても切れない", () => {
    const songs = [row("a", D1, "曲1", { label: "昼" }), row("b", D1, "曲1", { label: "夜" }), row("a", D2, "曲1")];
    const got = setlistsForArticle([show(D1, "昼", [item("曲1")]), show(D1, "夜", [item("曲1")]), show(D2, "千秋楽", [item("曲1")]), show("2026-07-17", "", [])], songs, all);
    expect(got.map((p) => p.map((s) => s.outfit))).toEqual([["a"], ["b"], ["a"], []]);
  });
});
