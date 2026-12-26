import { describe, expect, it } from "vitest";
import type { DossierMaterials } from "@/lib/domain/dossier-materials";
import { renderMeetGreetArticle } from "@/lib/meetgreet/article";
import type { ArticleAssetInput } from "./render";
import { guideFacts, type GuideTarget } from "./shape-facts";
import { GUIDE_ROWS, NO_FACTS, type GuideFacts, type MachineRow } from "./shape-guide";
import { renderLiveArticle } from "./templates/live";
import { renderItemArticle } from "./templates/item";

const asset = (id: string, a: Partial<ArticleAssetInput> & { url?: string | null }): ArticleAssetInput => ({
  id, kind: "text", title: "坂井新奈ブログ「見本」", canonicalDate: "2026-03-09", sortAt: null, excerpts: [],
  source: { kind: "web", title: a.title ?? "坂井新奈ブログ「見本」", url: a.url === undefined ? `https://www.hinatazaka46.com/s/official/diary/detail/${id}` : a.url, publishedAt: "2026-03-09" },
  ...a,
});
const STAFF = "https://www.hinatazaka46.com/s/official/diary/manager/list?ima=0000#article-1";
const materials = (m: Partial<DossierMaterials>): DossierMaterials => ({
  assets: [], reports: [], tiktoks: [], links: [], dossierThumb: null, firstImage: null, places: [], linkedPlaceIds: [], placeCertainties: {}, droppedByClearance: 0, ...m,
});
const facts = (template: Parameters<typeof guideFacts>[0]["template"], m: Partial<DossierMaterials>, target: GuideTarget | null = null, hasSketch = false) =>
  guideFacts({ template, itemCount: m.assets?.length ?? 0, placeCount: m.places?.length ?? 0, materials: materials(m), reports: m.reports ?? [], hasSketch, target });
const machine = (t: keyof typeof GUIDE_ROWS, id: string) => GUIDE_ROWS[t].find((r): r is MachineRow => r.kind === "machine" && r.id === id)!;
const show = (t: keyof typeof GUIDE_ROWS, id: string, f: GuideFacts) => [machine(t, id).example(f), machine(t, id).state(f).text];

const common = { reports: [], tiktoks: [], thumbnailUrl: null, dossier: { id: "d", updatedAt: "", itemCount: 0, title: "見本" }, today: "2026-12-27" };
const performance = (date: string) => ({ date, venue: "会場", label: "", note: "", songs: [], centerSongs: ["曲"] });

describe("灰色の行は、できる記事と同じことを言う", () => {
  it("ミーグリの冒頭の文は、その企画の開催日で作った、記事に入る文", () => {
    const target = { kind: "meetgreet" as const, date: "2026-03-08", format: "real" as const };
    const f = facts("meetgreet", {}, target);
    expect(f.lead).toMatch(/^2026年3月8日、リアルミート＆グリートが開催された。/);
    expect(renderMeetGreetArticle({ ...common, ...target, assets: [] }).body.split("\n")).toContain(f.lead);
    expect(show("meetgreet", "intro", f)).toEqual([f.lead, "作ると入る"]);
  });

  it("ライブの冒頭の文と表の列も同じ。中身の無い列は言わない", () => {
    const performances = [performance("2026-04-05"), performance("2026-04-04")];
    const f = facts("live", {}, { kind: "live", name: "見本のライブ", performances });
    expect(f.lead).toBe("2026年4月4日〜4月5日、見本のライブが開催された。坂井新奈は2公演に参加した。");
    const body = renderLiveArticle({ ...common, name: "見本のライブ", note: "", performances, commonSongs: [], assets: [] }).body;
    expect(body.split("\n")).toContain(f.lead);
    expect(body).toContain("| 日付 | 会場 | センター曲 |");
    expect(show("live", "setlist", f)).toEqual(["日付・会場・センター曲", "2 公演"]);
  });

  it("感想・関連メディアの数は、章に出るものだけ", () => {
    const assets = [
      asset("a", { excerpts: ["一", "二"] }),
      asset("s", { title: "ひなたぼっこ日記", url: STAFF, excerpts: ["スタッフの文"] }),
      asset("i", { kind: "image", title: "坂井新奈ブログ「見本」 (1/1)", ninaAppears: true }),
      asset("t", { title: "坂井新奈トーク", source: { kind: "other", title: "Talk", url: null, publishedAt: null } }),
    ];
    const target = { kind: "meetgreet" as const, date: "2026-03-08", format: "online" as const };
    const f = facts("meetgreet", { assets, tiktoks: ["https://www.tiktok.com/x"], reports: ["https://x.com/a/status/1"] }, target);
    const r = renderMeetGreetArticle({ ...common, ...target, assets, tiktoks: ["https://www.tiktok.com/x"] });
    expect(f.excerpts).toBe(r.parts.quotes.flatMap((q) => q.excerpts).length);
    expect(f.media.nina + f.media.other).toBe(r.parts.talks.length + r.parts.blogImages.length + r.parts.tiktoks.length);
    expect([f.excerpts, f.media, f.reports]).toEqual([2, { nina: 1, other: 2 }, 1]);

    // 物・おでかけは、文章のトークを出さない
    const item = facts("item", { assets });
    const ir = renderItemArticle({ ...common, places: [], assets });
    expect(item.media.nina + item.media.other).toBe(ir.parts.talks.length + ir.parts.blogImages.length);
    expect(show("item", "media", item)).toEqual(["着用・使用しているところ 1 件", "1 件"]);
  });

  it("画像は、本当に使うものを言う", () => {
    const target = { kind: "meetgreet" as const, date: "2026-03-08", format: "online" as const };
    expect(facts("meetgreet", { dossierThumb: "t", firstImage: "f" }, target, true).image).toBe("sketch");
    expect(facts("meetgreet", { dossierThumb: "t", firstImage: "f" }, target).image).toBe("thumb");
    expect(facts("meetgreet", { firstImage: "f" }, target).image).toBeNull(); // ミーグリ・ライブは「サムネ」だけ
    expect(show("item", "image", facts("item", { firstImage: "f" }))).toEqual(["企画に入れた最初の画像", "あり"]);
  });

  it("言葉: 冒頭の文は出典で変わる。作れないときは見本に「例:」が付き、わけが出る", () => {
    expect(facts("quote_blog", { assets: [asset("a", { excerpts: ["一"] })] })).toMatchObject({ lead: "坂井新奈ブログでの名言を紹介する。", excerpts: 1, excerptProblem: null });
    const magazine = asset("m", { title: "見本の雑誌", url: "https://example.com/m", excerpts: ["一"], source: { kind: "web", title: "見本の雑誌", url: "https://example.com/m", publishedAt: null } });
    expect(facts("quote_blog", { assets: [magazine] }).lead).toBe("『見本の雑誌』での坂井新奈の名言を紹介する。");
    const empty = facts("quote_blog", {});
    expect(show("quote_blog", "intro", empty)).toEqual(["例: 坂井新奈ブログでの名言を紹介する。", "まだ"]);
    expect(empty.excerptProblem).toBeNull();
    const two = facts("quote_blog", { assets: [asset("a", { excerpts: ["一"] }), asset("b", { excerpts: ["二"] })] });
    expect(two.lead).toBeNull();
    expect(show("quote_blog", "excerpts", two)[0]).toContain("2 本あります");
  });

  it("場所は、記事に渡るものをそのまま出す。編集メモは画面に送らない", () => {
    const place = (p: object) => ({ name: "店", placeId: null, lat: null, lng: null, address: null, googleMapsUrl: null, note: "", ...p });
    const f = facts("outing", { places: [place({ lat: 1, lng: 2, note: "内部のメモ" }), place({})] });
    expect(f.places.map((p) => p.name)).toEqual(["店", "店"]);
    expect(JSON.stringify(f)).not.toContain("内部のメモ");
    expect(show("outing", "places", f)[1]).toBe("2 件");
  });

  it("企画の値が無い間、日付や名前の入った見本には「例:」が付く", () => {
    for (const rows of Object.values(GUIDE_ROWS))
      for (const r of rows) if (r.kind === "machine" && /\d{4}年|ひな誕祭|紹介する。/.test(r.example(NO_FACTS))) expect(r.example(NO_FACTS)).toMatch(/^例: /);
  });
});
