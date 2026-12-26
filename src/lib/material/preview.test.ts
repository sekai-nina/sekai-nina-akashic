import { describe, expect, it } from "vitest";
import { findExcerpt, linkUrls, materialDate, materialRef, orderTexts, parseMaterialRef, previewFor, searchPreview, startNearHit, talkFlows, tweetIdOf, type PreviewText } from "./preview";

const talk = (id: string, title: string, date: string, isTalk = true) => ({ id, asset: { title, date }, preview: { talk: isTalk, texts: [] } });

describe("talkFlows", () => {
  it("同じ人・同じ日 (JST) のトークが続く所だけまとめ、並び順は変えない", () => {
    const items = [
      talk("a", "山田トーク 2026.11.10 19:13", "2026-11-10T10:13:00Z"),
      talk("b", "山田トーク 2026.11.10 23:50", "2026-11-10T14:50:00Z"),
      talk("c", "山田トーク 2026.11.11 0:10", "2026-11-10T15:10:00Z"),
      talk("d", "鈴木トーク 2026.11.11 0:20", "2026-11-10T15:20:00Z"),
      talk("e", "山田トーク 2026.11.11 0:30", "2026-11-10T15:30:00Z"),
    ];
    const flows = talkFlows(items);
    expect(flows.map((f) => f.items.map((i) => i.id).join(""))).toEqual(["ab", "c", "d", "e"]);
    expect(flows[0].head).toEqual({ speaker: "山田", day: "2026-11-10" });
    expect(flows[1].head).toBeNull();
  });

  it("トークでない素材・日付の無い素材・アセットの無い行はまとめない", () => {
    const blog = talk("a", "山田トーク のまとめ", "2026-11-10T10:00:00Z", false);
    const noDate = { id: "b", asset: { title: "山田トーク 1", date: null }, preview: { talk: true, texts: [] } };
    const link = { id: "c", asset: null, preview: null };
    expect(talkFlows([blog, blog, noDate, noDate, link, link]).every((f) => f.items.length === 1 && !f.head)).toBe(true);
  });
});

describe("素材の中身", () => {
  const t = (type: PreviewText["type"], text: string): PreviewText => ({ type, text, more: false });

  it("種類の順に並べ、同じ文は 1 つにする", () => {
    expect(orderTexts([t("transcript", "声"), t("asset_description", "同じ"), t("description", "同じ"), t("message_body", "文")]).map((x) => x.type)).toEqual(["message_body", "description", "transcript"]);
  });

  it("抜粋のある素材は本文の書き出しを送らない。トークは送る", () => {
    expect(previewFor(false, [t("body", "本文")], "抜粋").texts).toEqual([{ type: "body", text: "", more: true }]);
    expect(previewFor(false, [t("body", "本文")], " ").texts[0].text).toBe("本文");
    expect(previewFor(true, [t("message_body", "文")], "抜粋").texts[0].text).toBe("文");
  });

  it("検索で当たった所。短い文で同じことを 2 回出さない", () => {
    const talk = { talk: true, texts: [t("message_body", "短い文")] };
    expect(searchPreview(talk, "短い文")).toEqual({ preview: talk, excerpt: "" });
    expect(searchPreview(talk, "")).toEqual({ preview: talk, excerpt: "" });
    // 長いトークは文を残し、当たった所に印を付けられる形にする
    const long = { talk: true, texts: [t("message_body", `${"あ".repeat(100)}帽子の話${"い".repeat(100)}`)] };
    expect(searchPreview(long, "…あ帽子の話い…")).toEqual({ preview: long, excerpt: "…あ帽子の話い…" });
    // 畳むと出ない 3 つ目の文で当たったとき
    const third = { talk: false, texts: [t("body", "本文"), t("description", "説明"), t("ocr", "帽子")] };
    expect(searchPreview(third, "帽子").excerpt).toBe("帽子");
    // ブログの奥で当たったら、書き出しでなく当たった所を見せる
    const blog = { talk: false, texts: [{ ...t("body", "書き出し"), more: true }] };
    expect(searchPreview(blog, "…帽子の話…")).toEqual({ preview: { talk: false, texts: [{ type: "body", text: "", more: true }] }, excerpt: "…帽子の話…" });
  });

  it("見つかった所は、当たった言葉の少し手前から", () => {
    expect(startNearHit(`…${"あ".repeat(80)}Hat の話`, "ない hat")).toBe(`…${"あ".repeat(16)}Hat の話`);
    expect(startNearHit("帽子の話", "帽子")).toBe("帽子の話");
    expect(startNearHit(`${"あ".repeat(30)}ＨＡＴ`, "hat")).toBe(`…${"あ".repeat(16)}ＨＡＴ`);
    expect(startNearHit("帽子の話", "無い語")).toBe("帽子の話");
    expect(startNearHit(`🎂🎂${"あ".repeat(15)}帽子`, "帽子")).toBe(`…${"あ".repeat(15)}帽子`);
  });

  it("カードの頼み方は往復する。形の違うものは断る", () => {
    const id = "abcdefghij";
    expect(parseMaterialRef(materialRef(id))).toEqual({ id, sec: null });
    expect(parseMaterialRef(materialRef(id, 0))).toEqual({ id, sec: 0 });
    for (const bad of ["短い", `${id}@`, `${id}@1.5`, `${id}'`, null, { id }]) expect(parseMaterialRef(bad)).toBeNull();
  });

  it("抜粋の位置は空白・改行の違いを無視して探す", () => {
    const text = "あい\nう え お";
    const at = findExcerpt(text, "いうえ")!;
    expect(text.slice(at.from, at.to)).toBe("い\nう え");
    expect(findExcerpt(text, "かき")).toBeNull();
    expect(findExcerpt(text, "…いうえ…")).toEqual(at);
    expect(findExcerpt(text, "…")).toBeNull();
    expect(findExcerpt(text, " \n")).toBeNull();
  });

  it("日付は JST (UTC で切ると前の日になる)", () => {
    expect(materialDate("2026-11-10T15:10:00Z")).toEqual({ day: "2026-11-11", time: "0:10" });
    expect(materialDate(null)).toBeNull();
  });

  it("X のポストの ID と、改行で並んだ URL", () => {
    expect(tweetIdOf("https://twitter.com/a/status/123?s=20")).toBe("123");
    expect(tweetIdOf("https://x.com/i/web/status/123")).toBe("123");
    expect(tweetIdOf("https://x.com/a")).toBeNull();
    expect(tweetIdOf("https://notx.com/a/status/123")).toBeNull();
    expect(linkUrls(" https://a \r\n\nhttps://b")).toEqual(["https://a", "https://b"]);
  });
});
