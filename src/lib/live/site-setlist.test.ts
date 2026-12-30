import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSetlist, countParts, readArticleLive, splitAtFirstH2, type LiveInfo } from "./site-setlist";

const song = (title: string, extra: object = {}) => ({ title, participated: true, ...extra });
const outfits = [
  { id: "a", order: 1, name: "白い衣装", image: "https://example.com/a.png" },
  { id: "b", order: 2, name: "青い衣装", image: "https://example.com/b.png" },
  { id: "t1", order: 3, name: "白い T シャツ", picture: false, scene: "アンコール" },
  { id: "t2", order: 4, name: "黒い T シャツ", picture: false, scene: "アンコール" },
];
const read = (performances: object[], worn: object[] = outfits) => readArticleLive({ live: { name: "見本", performances, outfits: worn } })!;

const twoDays = read([
  { date: "2026-07-15", label: "", setlist: [song("曲1", { center: true, outfit: "a" }), song("曲2", { participated: false }), song("曲3", { outfit: "a" }), song("曲4", { outfit: "b" }), song("曲5", { outfit: "t1", section: "アンコール" })], setlist_source: { label: "見本の出典" } },
  { date: "2026-07-16", label: "", setlist: [song("曲1", { center: true, outfit: "a" }), song("曲2", { participated: false }), song("曲3", { outfit: "a" }), song("曲6", { outfit: "b", outfit_unsure: true }), song("曲5", { outfit: "t2", section: "アンコール" })] },
]);
const threeDays = read([
  { date: "2026-08-01", label: "昼公演", setlist: [song("曲1", { outfit: "a" })] },
  { date: "2026-08-01", label: "夜公演", setlist: [song("曲1", { outfit: "b" }), song("曲2")] },
  { date: "2026-08-02", label: "" },
]);
const again = read([{ date: "2026-08-01", setlist: [song("曲1", { outfit: "a" }), song("曲2", { outfit: "b" }), song("曲3", { outfit: "a" })] }]);

describe("記事のセットリスト (公開サイトの写し)", () => {
  it("2 公演は 1 本にまとめ、着替えとアンコールで分ける。出ていない曲では分けない", () => {
    const s = buildSetlist(twoDays)!;
    expect(s.switchable).toBe(false);
    const [view] = s.views;
    expect(view.blocks.map((b) => [b.section, b.picture?.no, b.songs.map((x) => [x.no, x.title, x.when])])).toEqual([
      [undefined, 1, [[1, "曲1", undefined], [2, "曲2", undefined], [3, "曲3", undefined]]],
      [undefined, 2, [[4, "曲4", "7/15のみ"], [4, "曲6", "7/16のみ"]]],
      ["アンコール", undefined, [[5, "曲5", undefined]]],
    ]);
    expect(view.blocks[2].names).toEqual([{ name: "白い T シャツ", when: "7/15" }, { name: "黒い T シャツ", when: "7/16" }]);
    expect(countParts(view.counts)).toEqual(["両日とも5曲のうち4曲"]);
  });

  it("3 公演からは公演ごとに切り替える。セトリの無い公演も分かる", () => {
    const s = buildSetlist(threeDays)!;
    expect(s.views.map((v) => v.name)).toEqual(["8/1 昼公演", "8/1 夜公演", "8/2"]);
    expect(s.views[2].missing).toEqual(["8/2"]);
  });

  it("セトリが無ければ null。ライブでない記事・形の違う設定欄でも落ちない", () => {
    expect(buildSetlist(read([{ date: "2026-08-01" }]))).toBeUndefined();
    expect(readArticleLive({ dossier: {} })).toBeNull();
    expect(readArticleLive(null)).toBeNull();
    expect(buildSetlist(readArticleLive({ live: { name: "昔の形" } })!)).toBeUndefined();
  });

  it("最初の h2 の手前で分ける", () => {
    expect(splitAtFirstH2('<p>前</p><h2 id="x">公演</h2><h2>次</h2>')).toEqual(["<p>前</p>", '<h2 id="x">公演</h2><h2>次</h2>']);
    expect(splitAtFirstH2("<p>章なし</p>")).toEqual(["<p>章なし</p>", ""]);
  });
});

// サイトは非公開のリポジトリなので、CI では飛ばす
const site = process.env.SITE_DIR && join(process.env.SITE_DIR, "src/utils/live-setlist.ts");
describe.skipIf(!site || !existsSync(site))("公開サイトの今のものと同じ結果", () => {
  it.each<[string, LiveInfo]>([["2 公演", twoDays], ["3 公演", threeDays], ["前の衣装に戻る", again]])("%s", async (_, live) => {
    const theirs = await import(/* @vite-ignore */ site!);
    const [ours, expected] = [buildSetlist(live)!, theirs.buildSetlist(live)];
    expect(ours).toEqual(expected);
    expect(ours.views.map((v) => countParts(v.counts))).toEqual(expected.views.map((v: { counts: never }) => theirs.countParts(v.counts)));
  });
});
