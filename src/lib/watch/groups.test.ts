import { describe, expect, it } from "vitest";
import { placeVideo, type WatchAsset, tagChange } from "./groups";
import { byYear, findVideos, metaText, type WatchVideo } from "./video";

const YT = "https://www.youtube.com/watch?v=abcdefghijk";
const asset = (title: string, over: Partial<WatchAsset> = {}): WatchAsset => ({ title, durationSec: 1500, storageKey: "drive1", tags: [], sources: [], nina: true, ...over });
const from = (publisher: string | null, url: string | null = null) => [{ publisher, url }];
const where = (a: WatchAsset) => {
  const p = placeVideo(a);
  return p && [p.group, p.title, p.no, p.clip];
};

describe("placeVideo", () => {
  it("番組の回は、番組名と回番号で分ける。回番号の無い録画・告知は並べない", () => {
    expect(where(asset("日向坂で会いましょう【後半】#395"))).toEqual(["hinaai", "後半", 395, false]);
    expect(where(asset("まだまだ！日向坂で会いましょう 【26/12/28配信】#395"))).toEqual(["madamada", "12/28 配信の回", 395, false]);
    expect(where(asset("日向坂になりましょう【番外編 前半】#2"))).toEqual(["hinanari", "番外編 前半", 2, false]);
    expect(where(asset("日向坂で会いましょう[260831-0120]", { sources: from("YouTube", "https://www.youtube.com/watch?v=260831-0120") }))).toBeNull();
  });

  it("チャンネルの動画は、出典の名前かタグで分ける。URL が shorts のものはショート", () => {
    expect(where(asset("企画", { sources: from("日向坂ちゃんねる", YT) }))).toEqual(["hinachan", "企画", null, false]);
    expect(where(asset("企画", { tags: ["日向坂46公式チャンネル"], sources: from(null, YT) }))).toEqual(["official", "企画", null, false]);
    expect(where(asset("短い", { sources: from("日向坂46公式チャンネル", "https://www.youtube.com/shorts/abcdefghijk") }))).toEqual(["official", "短い", null, true]);
  });

  it("MV は公式チャンネルにあっても MV の側だけ。個人 PV の盤も MV の側", () => {
    expect(where(asset("日向坂46『見本』MUSIC VIDEO", { sources: from("日向坂46公式チャンネル", YT) }))?.[0]).toBe("mv");
    expect(where(asset("日向坂46『見本』MUSIC VIDEO [abcdefghijk]"))?.[1]).toBe("日向坂46『見本』MUSIC VIDEO");
    expect(where(asset("「見本」MVメイキング", { durationSec: 260, sources: from("日向坂46公式") }))).toEqual(["mv", "「見本」MVメイキング", null, false]);
    expect(where(asset("撮影メイキング①", { durationSec: 60, sources: from("日向坂46公式") }))?.[3]).toBe(true);
    expect(where(asset("見本 TYPE-C Blu-ray「五期生個人PV（見本）」", { tags: ["BD"] }))?.[0]).toBe("mv");
    expect(placeVideo(asset("見本 TYPE-A Blu-ray「本編「見本」<前編>」", { tags: ["BD"] }))).toMatchObject({ group: "bluray", title: "本編「見本」<前編>", disc: "見本 TYPE-A" });
    expect(placeVideo(asset("見本のライブ Blu-ray DISC1「本編 (DAY2)」", { tags: ["BD"] }))).toMatchObject({ group: "bluray", title: "見本のライブ 本編 (DAY2)", disc: "DISC1" });
  });

  it("インスタの動画は長さで配信と投稿を分け、配信は誰のものか分かる題にする", () => {
    expect(where(asset("hinatazaka46 video 2026-10-03T11:02", { durationSec: 1785 }))?.slice(0, 2)).toEqual(["insta", "日向坂46のインスタライブ"]);
    expect(where(asset("hina17_kawata video 2026-12-25T12:53", { durationSec: 2375 }))?.[1]).toBe("河田陽菜のインスタライブ");
    expect(where(asset("someone.new video 2026-12-25T12:53", { durationSec: 2375 }))?.[1]).toBe("@someone.newのインスタライブ");
    // 投稿の最長 139 秒・長さがまだ分からないもの・ストーリー
    expect(placeVideo(asset("hinatazaka46 video 2026-10-03T11:02", { durationSec: 139 }))).toBeNull();
    expect(placeVideo(asset("hinatazaka46 video 2026-10-03T11:02", { durationSec: null }))).toBeNull();
    expect(placeVideo(asset("hinatazaka46 story 2026-10-03 11:02 #1", { sources: from("Instagram") }))).toBeNull();
  });

  it("手で付けたタグが、題名からの判定より優先する", () => {
    expect(placeVideo(asset("見本の番組", { tags: ["外番組"] }))).toMatchObject({ group: "tv", byTag: true });
    expect(placeVideo(asset("だれか SHOWROOM", { tags: ["外番組"] }))).toMatchObject({ group: "tv" });
    expect(placeVideo(asset("だれか SHOWROOM"))).toMatchObject({ group: "showroom", byTag: false });
  });

  it("トーク・ゲームの動画は、題やタグが当たっても並べない。個人の録画・宣伝の切り抜きも並べない", () => {
    expect(placeVideo(asset("日向坂で会いましょう【x】#1", { tags: ["トーク"] }))).toBeNull();
    expect(placeVideo(asset("SHOWROOM", { tags: ["外番組"], sources: from("Talk (Sony Music)") }))).toBeNull();
    expect(placeVideo(asset("SHOWROOM", { tags: ["外番組"], sources: from("Talk (Sony Music) 見本") }))).toBeNull();
    expect(placeVideo(asset("SHOWROOM", { sources: [{ url: null, publisher: null, metadata: { talk_message_id: 1 } }] }))).toBeNull();
    for (const p of ["ひなこい", "UNI'S ON AIR"]) expect(placeVideo(asset("日向坂46『x』MUSIC VIDEO", { sources: from(p) }))).toBeNull();
    expect(placeVideo(asset("坂井新奈　2025.10.25 4部 [abcdefghijk]", { sources: from("YouTube", YT) }))).toBeNull();
    for (const t of ["3部5枚", "teiten_20261018", "2026-07-16 五期生LIVE"]) expect(placeVideo(asset(t))).toBeNull();
  });

  it("TikTok は、坂井新奈が出るか言及のあるものだけを並べる。題で MV や SHOWROOM には入れない", () => {
    const clip = (nina: boolean) => asset("日向坂46『x』MUSIC VIDEO 公開", { sources: from("TikTok"), nina });
    expect(placeVideo(clip(true))).toMatchObject({ group: "tiktok" });
    expect(placeVideo(clip(false))).toBeNull();
  });
});

describe("画面の文字", () => {
  const v = (over: Partial<WatchVideo>): WatchVideo => ({ id: "a", group: "hinaai", title: "見本", no: 1, date: "2026-12-28", time: null, sec: 1515, disc: null, thumb: null, yt: null, drive: "d", by: "drive", clip: false, ...over });

  it("番組名・題・年月で探せる", () => {
    const list = [v({}), v({ id: "b", group: "tv", no: null, title: "ＡＢＣ", date: "2025-04-30" })];
    expect(findVideos(list, "ひなあい #1").map((x) => x.id)).toEqual(["a"]);
    expect(findVideos(list, "2025年 abc").map((x) => x.id)).toEqual(["b"]);
    expect(findVideos(list, " ")).toHaveLength(2);
  });

  it("日付の無いものは「日付なし」に分ける", () => {
    expect(byYear([v({}), v({ date: null })]).map((y) => y.label)).toEqual(["2026年", "日付なし"]);
  });

  it("今年でない日付には年を付ける。時刻と長さも出す", () => {
    expect(metaText(v({ time: "21:25" }), "2026", true)).toBe("ひなあい　12/28 21:25　25:15");
    expect(metaText(v({ date: "2025-01-02", sec: null, by: null }), "2026")).toBe("2025/1/2　YouTube で非公開");
  });
});

describe("tagChange", () => {
  it("移すときは前のまとまりを外す。盤の印 (BD) は残す", () => {
    expect(tagChange([], "tv")).toEqual({ add: "外番組", remove: [] });
    expect(tagChange(["SHOWROOM", "見本"], "tv")).toEqual({ add: "外番組", remove: ["SHOWROOM"] });
    expect(tagChange(["BD"], "mv")).toEqual({ add: "MV・メイキング・個人PV", remove: [] });
    expect(tagChange(["外番組"], "tv")).toEqual({ add: null, remove: [] });
  });
  it("外すのは、並びを決めているタグだけ", () => {
    expect(tagChange(["外番組", "BD"], null)).toEqual({ add: null, remove: ["外番組"] });
    expect(tagChange(["BD"], null)).toEqual({ add: null, remove: ["BD"] });
    expect(tagChange(["見本"], null)).toEqual({ add: null, remove: [] });
  });
  it("自動で入るまとまりには、手では入れない", () => {
    expect(tagChange([], "hinaai")).toEqual({ add: null, remove: [] });
  });
});
