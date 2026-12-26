import { describe, expect, it } from "vitest";

import { exclusionKey, isPureAppend, planAppend } from "@/lib/meetgreet/append";
import { groupFreshBySource, isFreshClip } from "../merge";
import { buildMaterialsText } from "../materials";
import { addCardPlaceFields, expandPlaceCards, insertPlaceCards } from "../place-cards";
import type { ArticleAssetInput } from "../render";
import {
  OUTING_BODY_PLACEHOLDER,
  OUTING_TEMPLATE,
  outingLocations,
  outingPrompt,
  renderOutingArticle,
} from "./outing";
import type { AiDraft, DossierPlace, DossierRenderInput } from "./types";

const BLOG_URL = "https://www.hinatazaka46.com/s/official/diary/detail/65510";

const asset = (over: Partial<ArticleAssetInput> & { id: string }): ArticleAssetInput => ({
  kind: "image",
  title: over.id,
  canonicalDate: "2025-08-18",
  sortAt: "2025-08-18T10:00:00.000Z",
  source: null,
  excerpts: [],
  ...over,
});

const blog = asset({
  id: "blog",
  kind: "text",
  title: "蔵盛妃那乃ブログ「布団の中で眠りに就く頃には『蔵盛妃那乃』」",
  source: { kind: "url", title: "布団の中で眠りに就く頃には", url: BLOG_URL, publishedAt: "2025-08-18" },
  text: "江ノ島でデートをしました。海鮮丼を食べました。",
  people: ["蔵盛妃那乃", "坂井新奈"],
});
const blogImage = asset({
  id: "img-1",
  title: "蔵盛妃那乃ブログ「布団の中で眠りに就く頃には『蔵盛妃那乃』」 (1/2)",
  source: { kind: "url", title: "布団の中で眠りに就く頃には", url: BLOG_URL, publishedAt: "2025-08-18" },
});
const talk = asset({
  id: "talk-1",
  title: "坂井新奈トーク 2025.8.18 20:31",
  canonicalDate: "2025-08-18",
  sortAt: "2025-08-18T11:31:00.000Z",
  source: { kind: "other", title: "Talk", url: null, publishedAt: null },
  caption: "江ノ島の海",
});

const places: DossierPlace[] = [
  { name: "べたなぎ", placeId: "place-1", lat: 35.3, lng: 139.48, address: "神奈川県藤沢市", googleMapsUrl: "https://maps.app.goo.gl/x", note: "" },
  { name: "江ノ島金魚", placeId: null, lat: 35.31, lng: 139.49, address: null, googleMapsUrl: "https://maps.app.goo.gl/y", note: "未昇格" },
  { name: "名前だけ", placeId: null, lat: null, lng: null, address: null, googleMapsUrl: null, note: "" },
];

const input = (assets: ArticleAssetInput[], p: DossierPlace[] = places): DossierRenderInput => ({
  dossier: { id: "d1", title: "蔵盛妃那乃と江ノ島デート", updatedAt: "2026-09-22T00:00:00.000Z", itemCount: assets.length },
  assets,
  reports: [],
  tiktoks: [],
  thumbnailUrl: null,
  places: p,
  today: "2026-09-22",
});

const draft: AiDraft = {
  body: "2025年8月頃、坂井新奈と蔵盛妃那乃は江ノ島にてデートをした^[1]。\n\n## 海鮮丼\n\n- 海鮮丼を食べた^[1]\n\t- [べたなぎ](https://maps.app.goo.gl/x)という店である\n- 出典の無い番号^[5]",
  tags: ["蔵盛妃那乃", "レジャー"],
  title: null,
  date: "2025-08-01",
  dateDisplay: "2025年8月頃",
};

describe("outingLocations", () => {
  it("昇格済みは place_id だけ、未昇格は座標 + Google マップ、座標の無い候補は落とす", () => {
    expect(outingLocations(places)).toEqual([
      { name: "べたなぎ", place_id: "place-1" },
      { name: "江ノ島金魚", lat: 35.31, lng: 139.49, google_maps_url: "https://maps.app.goo.gl/y" },
    ]);
  });
});

describe("renderOutingArticle", () => {
  it("AI の本文 + 機械の関連メディア (flat)、locations、date は下書きから", () => {
    const r = renderOutingArticle(input([talk, blogImage, blog]), draft);
    expect(r.title).toBe("蔵盛妃那乃と江ノ島デート");
    expect(r.body).toBe(
      [
        "2025年8月頃、坂井新奈と蔵盛妃那乃は江ノ島にてデートをした^[1]。",
        "",
        "## 海鮮丼",
        "",
        "- 海鮮丼を食べた^[1]",
        "\t- [べたなぎ](https://maps.app.goo.gl/x)という店である",
        "- 出典の無い番号",
        "",
        // べたなぎは本文に地図へのリンクがある。江ノ島金魚はどの章にも出ない。名前だけの候補はカードにできない
        "## 場所",
        "",
        "```cardlink",
        "url: https://maps.app.goo.gl/y",
        'title: "江ノ島金魚"',
        "host: maps.app.goo.gl",
        "lat: 35.31",
        "lng: 139.49",
        "```",
        "",
        "## 関連メディア",
        "",
        "- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]",
        "- 【ブログ・画像】蔵盛妃那乃ブログ「布団の中で眠りに就く頃には『蔵盛妃那乃』」 (1/2)^[1]",
        "",
      ].join("\n")
    );
    expect(r.sources.map((s) => [s.sourceNo, s.assetId])).toEqual([
      [1, "blog"],
      [2, "talk-1"],
    ]);
    expect(r.tags).toEqual(["蔵盛妃那乃", "レジャー"]);
    expect(r.dates).toEqual({ date: "2025-08-01", dateDisplay: "2025年8月頃", dateMode: null });
    expect(r.draft).toBe(true);
    expect(r.frontmatterExtra).toEqual({
      dossier: { id: "d1", updated_at: "2026-09-22T00:00:00.000Z", item_count: 3, synced_at: "2026-09-22" },
      locations: [
        { name: "べたなぎ", place_id: "place-1" },
        { name: "江ノ島金魚", lat: 35.31, lng: 139.49, google_maps_url: "https://maps.app.goo.gl/y" },
      ],
    });
    // 追記の内訳: 関連メディアだけ
    expect(r.parts.quotes).toEqual([]);
    expect(r.parts.talks).toHaveLength(1);
    expect(r.parts.blogImages).toHaveLength(1);
  });

  it("AI が書いてしまった `## 関連メディア` は落として機械の章に置き換える", () => {
    const r = renderOutingArticle(input([talk, blog], []), { ...draft, body: "冒頭^[1]。\n\n## 関連メディア\n\n- 勝手に書いた" });
    expect(r.body).toBe(
      "冒頭^[1]。\n\n## 関連メディア\n\n- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]\n"
    );
  });

  it("文章のトークは出典にはなるが関連メディアには載せない", () => {
    const textTalk = asset({
      id: "talk-text",
      kind: "text",
      title: "坂井新奈トーク 2025.8.18 21:00",
      sortAt: "2025-08-18T12:00:00.000Z",
      source: { kind: "other", title: "Talk", url: null, publishedAt: null },
      text: "楽しかった",
    });
    const r = renderOutingArticle(input([talk, textTalk, blog]), draft);
    expect(r.sources.map((s) => s.assetId)).toEqual(["blog", "talk-1", "talk-text"]);
    expect(r.body).toContain("- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]");
    expect(r.body).not.toContain("21:00");
    expect(r.parts.talks.map((t) => t.assetId)).toEqual(["talk-1"]);
  });

  it("下書きが無ければプレースホルダ + 関連メディア。場所候補が無ければ locations を出さない", () => {
    const r = renderOutingArticle(input([talk], []), null);
    expect(r.body.startsWith(`${OUTING_BODY_PLACEHOLDER}\n\n## 関連メディア`)).toBe(true);
    expect(r.frontmatterExtra).toEqual({
      dossier: { id: "d1", updated_at: "2026-09-22T00:00:00.000Z", item_count: 1, synced_at: "2026-09-22" },
    });
    expect(r.dates.date).toBeNull();
  });

  it("非公開の聖地も linkedPlaceIds から placeIds に入り、locations・AI には出ない (#283)", () => {
    // 非公開の聖地 (place-secret) は places に入らず、ID だけ linkedPlaceIds で来る
    const r = renderOutingArticle({ ...input([talk]), linkedPlaceIds: ["place-1", "place-secret"] }, draft);
    expect(r.placeIds).toEqual(["place-1", "place-secret"]);
    expect(JSON.stringify(r.frontmatterExtra)).not.toContain("place-secret");
    const p = outingPrompt({ ...input([blog, talk]), linkedPlaceIds: ["place-1", "place-secret"] }, {
      existingTitles: [],
      tagVocabulary: [],
    });
    expect(p.user).not.toContain("place-secret");
  });

  it("linkedPlaceIds が無ければ昇格済みの場所候補から placeIds を作る", () => {
    expect(renderOutingArticle(input([talk]), draft).placeIds).toEqual(["place-1"]);
  });

  it("プロンプトに場所候補と素材が入り、system は 2 ブロック", () => {
    const p = outingPrompt(input([blog, talk]), { existingTitles: ["ひとりパフェ"], tagVocabulary: ["飲食店", "レジャー"] });
    expect(p.system).toHaveLength(2);
    expect(p.system[0]).toContain("引用はしない");
    expect(p.system[0]).toContain("編集の鉄則");
    expect(p.user).toContain("## 場所候補");
    // URL は渡さず、カードの番号を振る (名前だけの候補にはカードが無い)
    expect(p.user).toContain("- べたなぎ / 神奈川県藤沢市 → `{{場所:1}}`");
    expect(p.user).toContain("- 江ノ島金魚 → `{{場所:2}}`");
    expect(p.user).toContain("- 名前だけ (カードなし)");
    expect(p.user).not.toContain("https://maps.app.goo.gl/x");
    // 編集メモは AI に渡さない
    expect(p.user).not.toContain("未昇格");
    expect(p.user).toContain("### ^[1] 蔵盛妃那乃ブログ");
    expect(p.included).toBe(2);
  });

  it("人が手直しで削ってきたもの (別の話題・同行者だけの話・投稿したこと) を書かないよう指示する", () => {
    const p = outingPrompt(input([blog]), { existingTitles: [], tagVocabulary: [] });
    expect(p.system[0]).toContain("## 書かないこと");
    expect(p.system[0]).toContain("タイトルの出来事以外の話題");
    expect(p.system[0]).toContain("同行者だけの話");
    expect(p.system[0]).toContain("投稿したこと自体");
    // 見本は手直し済みの記事。推測だらけの江ノ島デートはもう見せない
    expect(p.system[0]).toContain("石塚瑶季と餃子");
    expect(p.system[0]).not.toContain("おそらく");
  });

  it("場所の無い出来事 (観た作品・思い出) もこのテンプレートで書けるよう指示する", () => {
    const p = outingPrompt(input([blog]), { existingTitles: [], tagVocabulary: [] });
    expect(p.system[0]).toContain("場所の無い出来事・作品の記事も同じテンプレートで書く");
    expect(p.system[0]).toContain("話題が 1 つなら `##` を立てず");
    expect(p.system[0]).toContain("date も dateDisplay も null");
  });

  it("画面で直したルール文があれば system の前半を差し替え、語彙のブロックはそのまま", () => {
    const base = { existingTitles: ["ひとりパフェ"], tagVocabulary: ["飲食店"] };
    const p = outingPrompt(input([blog]), { ...base, rules: "直したルール" });
    expect(p.system[0]).toBe("直したルール");
    // ルール文を差し替えても、トークの決まりは外れない
    expect(p.system[1]).toContain("トークの文は引用しない。何があったかだけを自分の文で書く。");
    expect(p.system[1]).toBe(outingPrompt(input([blog]), base).system[1]);
    // 空白だけなら既定
    expect(outingPrompt(input([blog]), { ...base, rules: "  \n" }).system[0]).toBe(OUTING_TEMPLATE.defaultRules);
  });
});

describe("outing の追記 (関連メディアは flat)", () => {
  it("新しいトークを `## 関連メディア` の箇条書きに小見出し無しで足す", () => {
    const r = renderOutingArticle(input([talk, blogImage, blog]), draft);
    const existing = r.body.replace("- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]\n", "");
    const p = planAppend({
      existingBody: existing,
      parts: r.parts,
      sources: r.sources,
      existingSources: [{ sourceNo: 1, assetId: "blog", url: BLOG_URL }],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.empty).toBe(false);
    expect(p.newSources.map((s) => s.sourceNo)).toEqual([2]);
    expect(p.body).not.toContain("### トーク");
    // トークはブログ画像の前 (フル生成と同じ並び)
    expect(p.body).toContain("- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]\n- 【ブログ・画像】蔵盛妃那乃ブログ「布団の中で眠りに就く頃には『蔵盛妃那乃』」 (1/2)^[1]\n");
  });

  it("関連メディアの章が無い記事には章ごと足す (導入文は書かない)", () => {
    const r = renderOutingArticle(input([talk, blog]), draft);
    const p = planAppend({
      existingBody: "本文だけ。\n",
      parts: r.parts,
      sources: r.sources,
      existingSources: [{ sourceNo: 1, assetId: "blog", url: BLOG_URL }],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.body).toBe("本文だけ。\n\n## 関連メディア\n\n- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]\n");
  });

  it("画像を全部外すと、ブログの本文の出典も提示しない (反映待ちの判定はこれに合わせている)", () => {
    const r = renderOutingArticle(input([blogImage, blog]), draft);
    const p = planAppend({
      existingBody: "本文だけ。\n",
      parts: r.parts,
      sources: r.sources,
      existingSources: [],
      excluded: [exclusionKey("blogImage", "img-1")],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.empty).toBe(true);
    expect(p.newSources).toEqual([]);
  });

  it("坂井新奈が出ている画像だけを足すとき、中身の無い「そのほか」を作らない", () => {
    const r = renderOutingArticle(input([{ ...talk, ninaAppears: true }, blog]), draft);
    const p = planAppend({
      existingBody: "本文。\n\n## 関連メディア\n\n- 【ブログ・画像】前からある写真^[1]\n",
      parts: r.parts,
      sources: r.sources,
      existingSources: [{ sourceNo: 1, assetId: "blog", url: BLOG_URL }],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.body).toContain("### 坂井新奈が出ているもの");
    expect(p.body).not.toContain("### そのほか");
  });

  it("種別だけの動画の行の前にトークを足す (フル生成の並び)", () => {
    const r = renderOutingArticle(input([talk, blog]), draft);
    const p = planAppend({
      existingBody: "本文だけ。\n\n## 関連メディア\n\n- 【動画】番組^[1]\n",
      parts: r.parts,
      sources: r.sources,
      existingSources: [{ sourceNo: 1, assetId: "blog", url: BLOG_URL }],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.body).toBe("本文だけ。\n\n## 関連メディア\n\n- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]\n- 【動画】番組^[1]\n");
  });

  it("前の小見出し「写っているもの」のある公開済みの記事には、そこへ足す", () => {
    const r = renderOutingArticle(input([{ ...talk, ninaAppears: true }, blog]), draft);
    const existing = "本文。\n\n## 関連メディア\n\n### 坂井新奈が写っているもの\n\n- 【ブログ・画像】前からある写真^[1]\n";
    const p = planAppend({
      existingBody: existing,
      parts: r.parts,
      sources: r.sources,
      existingSources: [{ sourceNo: 1, assetId: "blog", url: BLOG_URL }],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.body).toContain("### 坂井新奈が写っているもの\n\n- 【トーク・画像】");
    expect(p.body).not.toContain("### 坂井新奈が出ているもの");
  });

  it("坂井新奈が出ているものがあれば、新しい章を小見出しで分ける", () => {
    const r = renderOutingArticle(input([{ ...talk, ninaAppears: true }, blog]), draft);
    const p = planAppend({
      existingBody: "本文だけ。\n",
      parts: { ...r.parts, blogImages: [{ assetId: "img", line: "- 【ブログ・画像】別の写真^[1]" }] },
      sources: r.sources,
      existingSources: [{ sourceNo: 1, assetId: "blog", url: BLOG_URL }],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.body).toBe(
      "本文だけ。\n\n## 関連メディア\n\n### 坂井新奈が出ているもの\n\n- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]\n\n### そのほか\n\n- 【ブログ・画像】別の写真^[1]\n"
    );
  });

  it("小見出しの無い既存の章に出ているものを足すときは、末尾に小見出しを作る (既存の行は動かさない)", () => {
    const existing = "本文。\n\n## 関連メディア\n\n- 【ブログ・画像】前からある^[1]\n";
    const p = planAppend({
      existingBody: existing,
      parts: {
        quotes: [],
        reports: [],
        tiktoks: [],
        talks: [],
        blogImages: [
          { assetId: "a", line: "- 【ブログ・画像】写っている^[1]", ninaAppears: true },
          { assetId: "b", line: "- 【ブログ・画像】写っていない^[1]" },
        ],
      },
      sources: [],
      existingSources: [{ sourceNo: 1, assetId: "blog", url: BLOG_URL }],
      layout: OUTING_TEMPLATE.appendLayout,
    });
    expect(p.body).toBe(
      existing +
        "\n### 坂井新奈が出ているもの\n\n- 【ブログ・画像】写っている^[1]\n\n### そのほか\n\n- 【ブログ・画像】写っていない^[1]\n"
    );
    expect(isPureAppend(existing, p.body)).toBe(true);
  });
});

describe("renderOutingArticle (坂井新奈が出ているもの)", () => {
  it("出ているものがあれば関連メディアを 2 つの小見出しに分け、導入文は書かない", () => {
    const r = renderOutingArticle(input([{ ...talk, ninaAppears: true }, blogImage, blog]), draft);
    expect(r.body).toContain(
      [
        "## 関連メディア",
        "",
        "### 坂井新奈が出ているもの",
        "",
        "- 【トーク・画像】坂井新奈トーク 2025.8.18 20:31^[2]",
        "",
        "### そのほか",
        "",
        "- 【ブログ・画像】蔵盛妃那乃ブログ「布団の中で眠りに就く頃には『蔵盛妃那乃』」 (1/2)^[1]",
        "",
      ].join("\n")
    );
    expect(r.body).not.toContain("このおでかけに関する記録");
  });
});

describe("出典済みの素材に後から足したメモ・抜粋", () => {
  const assets = [blog, blogImage, talk];

  it("isFreshClip: 取り込んだあとに入れたメモ・抜粋つきのクリップだけ", () => {
    const synced = new Date("2026-10-29T17:58:00Z");
    const after = new Date("2026-10-29T18:13:00Z");
    expect(isFreshClip({ createdAt: after, note: "バタービールを飲んだ", excerpt: "" }, synced)).toBe(true);
    expect(isFreshClip({ createdAt: after, note: "", excerpt: "海鮮丼を食べました。" }, synced)).toBe(true);
    expect(isFreshClip({ createdAt: after, note: " ", excerpt: "" }, synced)).toBe(false);
    expect(isFreshClip({ createdAt: new Date("2026-10-29T17:00:00Z"), note: "メモ", excerpt: "" }, synced)).toBe(false);
    expect(isFreshClip({ createdAt: after, note: "メモ", excerpt: "" }, null)).toBe(false);
  });

  it("groupFreshBySource: ブログ画像はブログの番号に寄せ、素材に無いアセットは捨てる", () => {
    const grouped = groupFreshBySource(assets, [
      { id: "i1", assetId: "blog", note: "カチューシャをしている", excerpt: "" },
      { id: "i2", assetId: "img-1", note: "杖を持っている", excerpt: "" },
      { id: "i3", assetId: "talk-1", note: "マグネットを買った", excerpt: "" },
      { id: "i4", assetId: "gone", note: "機密で落ちた", excerpt: "" },
    ]);
    expect([...grouped.entries()]).toEqual([
      [1, { excerpts: [], notes: ["カチューシャをしている", "杖を持っている"], itemIds: ["i1", "i2"] }],
      [2, { excerpts: [], notes: ["マグネットを買った"], itemIds: ["i3"] }],
    ]);
  });

  it("buildMaterialsText: 既存の出典はメモだけを渡し、本文は渡さない", () => {
    const fresh = groupFreshBySource(assets, [{ id: "i1", assetId: "blog", note: "バタービールを飲んだ", excerpt: "" }]);
    const m = buildMaterialsText(input(assets), new Set(), fresh);
    expect(m.text).toContain("バタービールを飲んだ");
    expect(m.text).not.toContain("江ノ島でデートをしました");
    expect(m.text).toContain("上のメモ・抜粋だけが新しい");
    expect(m.included).toBe(1);
  });
});

/** 置かれるカードの座標の行 (fixture の places の URL ごと) */
const COORDS: Record<string, string[]> = {
  "https://maps.app.goo.gl/x": ["place_id: place-1", "lat: 35.3", "lng: 139.48"],
  "https://maps.app.goo.gl/y": ["lat: 35.31", "lng: 139.49"],
};

describe("expandPlaceCards", () => {
  const card = (name: string, url: string, host: string) =>
    ["```cardlink", `url: ${url}`, `title: "${name}"`, `host: ${host}`, ...(COORDS[url] ?? []), "```"].join("\n");

  it("{{場所:K}} の行を Google マップのリンクカードにする。知らない番号は落とす", () => {
    const body = "## 海鮮丼\n\n- 海鮮丼を食べた^[1]\n\n{{場所:1}}\n\n## 金魚\n\n- 金魚を見た^[1]\n\n{{場所:9}}\n";
    expect(expandPlaceCards(body, places)).toBe(
      `## 海鮮丼\n\n- 海鮮丼を食べた^[1]\n\n${card("べたなぎ", "https://maps.app.goo.gl/x", "maps.app.goo.gl")}\n\n## 金魚\n\n- 金魚を見た^[1]\n\n`
    );
  });

  it("同じ場所のカードは 1 つだけ (本文にもうあるもの・2 回目の印は落とす)", () => {
    const already = `## 海鮮丼\n\n${card("べたなぎ", "https://maps.app.goo.gl/x", "maps.app.goo.gl")}\n\n{{場所:1}}\n`;
    expect(expandPlaceCards(already, places)).not.toContain("{{場所:1}}");
    expect(expandPlaceCards(already, places).match(/```cardlink/g)).toHaveLength(1);
  });

  it("URL の無い候補は座標で検索するリンクにする", () => {
    const p: DossierPlace[] = [{ name: "海", placeId: null, lat: 35.1, lng: 139.2, address: null, googleMapsUrl: null, note: "" }];
    expect(expandPlaceCards("{{場所:1}}\n", p)).toContain("url: https://www.google.com/maps/search/?api=1&query=35.1,139.2");
  });

  it("下書きの印は保存する本文で展開される", () => {
    const r = renderOutingArticle(input([blog]), { ...draft, body: "## 海鮮丼\n\n- 海鮮丼を食べた^[1]\n\n{{場所:1}}" });
    expect(r.body).toContain("url: https://maps.app.goo.gl/x");
    expect(r.body).not.toContain("{{場所");
  });
});

describe("insertPlaceCards", () => {
  const card = (name: string, url: string) =>
    ["```cardlink", `url: ${url}`, `title: "${name}"`, "host: maps.app.goo.gl", ...(COORDS[url] ?? []), "```"].join("\n");
  const two = places.slice(0, 2);

  it("名前が出てくる ## の末尾に置く。どの場所も出てこなければ関連メディアの前", () => {
    const body = "## 海鮮丼\n\n- べたなぎで海鮮丼\n\n## 海\n\n- 海を見た\n\n## 関連メディア\n\n- [x](https://x)\n";
    expect(insertPlaceCards(body, two.slice(0, 1)).body).toBe(
      `## 海鮮丼\n\n- べたなぎで海鮮丼\n\n${card("べたなぎ", "https://maps.app.goo.gl/x")}\n\n## 海\n\n- 海を見た\n\n## 関連メディア\n\n- [x](https://x)\n`
    );
    const r = insertPlaceCards(body, [{ ...two[1], name: "知らない店" }]);
    expect(r.body).toBe(
      `## 海鮮丼\n\n- べたなぎで海鮮丼\n\n## 海\n\n- 海を見た\n\n${card("知らない店", "https://maps.app.goo.gl/y")}\n\n## 関連メディア\n\n- [x](https://x)\n`
    );
    expect(r.placements).toEqual([{ name: "知らない店", heading: null }]);
  });

  it("名前が出てこない場所は訪問順で直前の場所と同じ節", () => {
    const body = "## 1日目\n\n- べたなぎ\n\n## 2日目\n\n- 江ノ島金魚\n";
    const r = insertPlaceCards(body, [two[0], { ...two[1], name: "海を見た場所", googleMapsUrl: "https://maps.app.goo.gl/z" }, two[1]]);
    expect(r.placements).toEqual([
      { name: "べたなぎ", heading: "1日目" },
      { name: "海を見た場所", heading: "1日目" },
      { name: "江ノ島金魚", heading: "2日目" },
    ]);
  });

  it("見出しの無い本文は最後に置く。補足・おまけの前に置く", () => {
    expect(insertPlaceCards("- べたなぎに行った\n", two.slice(0, 1)).body).toBe(
      `- べたなぎに行った\n\n${card("べたなぎ", "https://maps.app.goo.gl/x")}\n`
    );
    expect(insertPlaceCards("- 行った\n\n## 補足\n\n- メモ\n", two.slice(0, 1)).body).toBe(
      `- 行った\n\n${card("べたなぎ", "https://maps.app.goo.gl/x")}\n\n## 補足\n\n- メモ\n`
    );
  });

  it("「前」を落とした名前でも探す", () => {
    const r = insertPlaceCards("## 中華街\n\n- 小籠包\n\n## 海\n\n- べたなぎの近く\n", [{ ...two[0], name: "べたなぎ前" }]);
    expect(r.placements).toEqual([{ name: "べたなぎ前", heading: "海" }]);
  });

  it("先頭の語でも探す。同じ節の場所は並び順のまま", () => {
    const p: DossierPlace[] = [
      { ...two[0], name: "べたなぎ 本店" },
      { ...two[1], name: "江ノ島金魚" },
    ];
    const r = insertPlaceCards("## 江ノ島\n\n- べたなぎと江ノ島金魚\n", p);
    expect(r.body).toBe(
      `## 江ノ島\n\n- べたなぎと江ノ島金魚\n\n${card("べたなぎ 本店", "https://maps.app.goo.gl/x")}\n\n${card("江ノ島金魚", "https://maps.app.goo.gl/y")}\n`
    );
  });

  it("差し込む所のほかの空行は触らない", () => {
    const body = "前置き\n\n\n## 海鮮丼\n\n- べたなぎ\n\n\n## 海\n\n- 海\n";
    expect(insertPlaceCards(body, two.slice(0, 1)).body).toBe(
      `前置き\n\n\n## 海鮮丼\n\n- べたなぎ\n\n\n${card("べたなぎ", "https://maps.app.goo.gl/x")}\n\n## 海\n\n- 海\n`
    );
  });

  it("URL が違っても同じ名前のカードがあれば足さず、そのカードに place_id を足す", () => {
    const other = ["```cardlink", "url: https://maps.google.com/?cid=1", 'title: "べたなぎ"', "host: maps.google.com", "```"].join("\n");
    const body = `## 海鮮丼\n\n${other}\n`;
    expect(insertPlaceCards(body, two.slice(0, 1)).placements).toEqual([]);
    expect(addCardPlaceFields(body, two.slice(0, 1)).body).toContain('title: "べたなぎ"\nhost: maps.google.com\nplace_id: place-1\nlat: 35.3');
  });

  it("もうカードがある場所は足さず、何も無ければ本文をそのまま返す", () => {
    const body = `## 海鮮丼\n\n${card("べたなぎ", "https://maps.app.goo.gl/x")}\n`;
    expect(insertPlaceCards(body, two.slice(0, 1))).toEqual({ body, placements: [] });
  });
});

describe("addCardPlaceFields", () => {
  it("座標だけあるカードには place_id だけ足す", () => {
    const withCoords = ["```cardlink", "url: https://maps.app.goo.gl/x", 'title: "べたなぎ"', "lat: 35.3", "lng: 139.48", "```"].join("\n");
    expect(addCardPlaceFields(withCoords, places).body).toBe(
      ["```cardlink", "url: https://maps.app.goo.gl/x", 'title: "べたなぎ"', "lat: 35.3", "lng: 139.48", "place_id: place-1", "```"].join("\n")
    );
  });

  const old = (name: string, url: string) =>
    ["```cardlink", `url: ${url}`, `title: "${name}"`, "host: maps.app.goo.gl", "```"].join("\n");

  it("前のカードに place_id / lat / lng を足す。ほかのカード・本文は触らない", () => {
    const other = ["```cardlink", "url: https://example.com", 'title: "外部"', "```"].join("\n");
    const body = `## 海鮮丼\n\n- べたなぎ\n\n${old("べたなぎ", "https://maps.app.goo.gl/x")}\n\n${other}\n`;
    const r = addCardPlaceFields(body, places);
    expect(r.body).toBe(
      `## 海鮮丼\n\n- べたなぎ\n\n${["```cardlink", "url: https://maps.app.goo.gl/x", 'title: "べたなぎ"', "host: maps.app.goo.gl", "place_id: place-1", "lat: 35.3", "lng: 139.48", "```"].join("\n")}\n\n${other}\n`
    );
    expect(r.names).toEqual(["べたなぎ"]);
  });

  it("もう全部あるカード・ID も座標も無い場所は触らない (2 回目は何もしない)", () => {
    const once = addCardPlaceFields(old("べたなぎ", "https://maps.app.goo.gl/x"), places).body;
    expect(addCardPlaceFields(once, places)).toEqual({ body: once, names: [] });
    const noCoord = old("海", "https://maps.app.goo.gl/x");
    expect(addCardPlaceFields(noCoord, [{ ...places[0], placeId: null, lat: null, lng: null }]).names).toEqual([]);
  });
});
