import { describe, expect, it } from "vitest";
import { parseArticle, renderArticleMarkdown } from "./frontmatter";
import { dropExtraLocation, hasInlineLocation, mentionsPlace, redactBody, redactMarkdown, syncCards, type PlaceIdentity } from "./place-redact";
import { dirtyAfterImport } from "./verify";

const hidden: PlaceIdentity = { id: "p-hidden", name: "ひみつ食堂 架空店", googleMapsUrl: "https://maps.google.com/?cid=111&g_mp=abc", latitude: 35.1234567, longitude: 139.7654321 };
const open: PlaceIdentity = { id: "p-open", name: "みんみん亭", googleMapsUrl: "https://maps.google.com/?cid=222", latitude: 36.5, longitude: 139.8 };
const inline = { lat: hidden.latitude, lng: hidden.longitude, name: hidden.name, google_maps_url: hidden.googleMapsUrl };
const card = (p: PlaceIdentity, id = true) =>
  `\`\`\`cardlink\nurl: ${p.googleMapsUrl}\ntitle: "${p.name}"\nhost: maps.google.com\n${id ? `place_id: ${p.id}\n` : ""}lat: ${p.latitude}\nlng: ${p.longitude}\n\`\`\``;

const render = (over: object = {}) =>
  renderArticleMarkdown({ shortId: "abc1234", title: "架空の記事", body: "本文。", hiddenPlaces: [hidden], publishablePlaceIds: new Set([open.id]), footnoteTimes: true, ...over }).markdown;

describe("書き出しから限定の聖地を除く", () => {
  it("ID なしの直書きを、名前・URL・座標のどれでも除く", () => {
    const { name, google_maps_url, lat, lng } = inline;
    for (const loc of [inline, { name }, { name: "別の書き方", google_maps_url: "https://maps.google.com/?cid=111" }, { name: "別の書き方", lat, lng }]) {
      const md = render({ frontmatterExtra: { locations: [loc] } });
      expect(md).not.toContain("locations");
      expect(md).not.toMatch(/ひみつ食堂|cid=111|35\.123/);
    }
    expect(google_maps_url).toContain("cid=111");
  });

  it("ほかの直書きの場所は残す", () => {
    const md = render({ frontmatterExtra: { locations: [inline, { name: "どこかの海", lat: 35, lng: 139 }] } });
    expect(parseArticle(md).extra.locations).toEqual([{ name: "どこかの海", lat: 35, lng: 139 }]);
  });

  it("同じ座標でも、URL も名前も違う店は残す (同じ建物の別の店)", () => {
    const other = { ...inline, name: "となりの店", google_maps_url: "https://maps.google.com/?cid=333" };
    expect(parseArticle(render({ frontmatterExtra: { locations: [other] } })).extra.locations).toEqual([other]);
  });

  it("記事に付いた公開の聖地と同じ場所の直書きは、二重に出さない", () => {
    const md = render({
      frontmatterExtra: { locations: [{ name: open.name, lat: open.latitude, lng: open.longitude }] },
      linkedPlaces: [open],
      places: [{ placeId: open.id, name: open.name, classification: "internal", sortOrder: 0, certainty: "confirmed", certaintyNote: "" }],
    });
    expect(parseArticle(md).extra.locations).toEqual([{ name: open.name, place_id: open.id }]);
  });

  it("地図のカードを ID あり・なしとも除く。ほかのカードと文章は変えない", () => {
    const body = `前の文。\n\n${card(hidden)}\n\n中の文。\n\n${card(open)}\n\n${card(hidden, false)}\n\n後の文。\n`;
    expect(redactBody(body, [hidden])).toBe(`前の文。\n\n中の文。\n\n${card(open)}\n\n後の文。\n`);
  });

  it("消された聖地の ID のカードも除く", () => {
    const gone = { ...hidden, id: "p-gone", name: "閉店した店", googleMapsUrl: "https://maps.google.com/?cid=999", latitude: 1, longitude: 2 };
    expect(render({ body: `文。\n\n${card(gone)}` })).not.toContain("閉店した店");
  });

  it("カードだけの「場所」の章は見出しごと消す。ほかに中身があれば残す", () => {
    expect(redactBody(`文。\n\n## 場所\n\n${card(hidden)}\n\n## 関連メディア\n\n- あ`, [hidden])).toBe("文。\n\n## 関連メディア\n\n- あ");
    expect(redactBody(`文。\n\n## 場所\n\n${card(hidden)}\n\n${card(open)}\n`, [hidden])).toBe(`文。\n\n## 場所\n\n${card(open)}\n`);
    expect(redactBody(`文。\n\n## 場所\n\n${card(hidden)}`, [hidden]).trimEnd()).toBe("文。");
  });

  it("商品のカードは、題名が聖地と同じでも触らない", () => {
    const shop = `\`\`\`cardlink\nurl: https://shop.example.com/a\ntitle: "${hidden.name}"\nhost: shop.example.com\n\`\`\``;
    expect(redactBody(shop, [hidden])).toBe(shop);
  });

  it("公開に戻すと、座標もカードも元どおり出る (DB の本文は変えていない)", () => {
    const input = { body: `文。\n\n${card(hidden)}`, frontmatterExtra: { locations: [inline] } };
    const before = render({ ...input, hiddenPlaces: [], publishablePlaceIds: new Set([open.id, hidden.id]) });
    expect(render(input)).not.toContain(hidden.name);
    expect(before).toContain(card(hidden));
    expect(before).toContain("google_maps_url");
  });
});

describe("公開リポジトリのファイルから 1 つの聖地だけを抜く", () => {
  const others = { source: undefined, tags: ["食べ物", "#5 の話"], date: "2026-12-01" };
  const input = { ...others, body: `文。\n\n${card(hidden)}\n\nおわり。\n`, frontmatterExtra: { dossier: { id: "d", item_count: 3 }, locations: [inline, { name: "どこかの海", lat: 35, lng: 139 }] } };
  const file = render({ ...input, hiddenPlaces: [], publishablePlaceIds: undefined });

  it("Akashic の書き出しと 1 文字も違わない", () => {
    expect(redactMarkdown(file, hidden)).toBe(render({ ...input, publishablePlaceIds: undefined }));
  });

  it("place_id の要素も抜き、最後の 1 つなら locations ごと消す", () => {
    const raw = `---\ntitle: "引用符つき" # メモ\nlocations:\n  - name: 旧名\n    place_id: ${hidden.id}\ndraft: true\n---\n\n文。\n`;
    expect(redactMarkdown(raw, hidden)).toBe(`---\ntitle: "引用符つき" # メモ\ndraft: true\n---\n\n文。\n`);
  });

  it("その聖地が無いファイルは 1 文字も変えない", () => {
    const raw = `---\ntitle:   'x'\nlocations:\n- {name: みんみん亭, place_id: p-open}\n---\n文。\n\n\n`;
    expect(redactMarkdown(raw, hidden)).toBe(raw);
  });

  it("文章に書いた店名は残し、残っていることが分かる", () => {
    const out = redactMarkdown(file.replace("おわり。", "ひみつ食堂 架空店で食べた。"), hidden);
    expect(out).toContain("ひみつ食堂 架空店で食べた。");
    expect(mentionsPlace(out, hidden)).toBe(true);
    expect(mentionsPlace(redactMarkdown(file, hidden), hidden)).toBe(false);
  });
});

describe("取り込み・直書き・カードの更新", () => {
  it("限定の聖地が残ったファイルを取り込んだら、未送信にする。残っていなければしない", () => {
    const body = `文。\n\n${card(hidden)}`;
    const cols = { shortId: "abc1234", title: "架空の記事", body, path: "x.md", frontmatterExtra: {}, slug: null, type: null, tags: [] };
    const redact = { hiddenPlaces: [hidden], publishablePlaceIds: new Set([open.id]) };
    const args = [cols as unknown as Parameters<typeof dirtyAfterImport>[1], [], []] as [Parameters<typeof dirtyAfterImport>[1], [], []];
    expect(dirtyAfterImport(render({ body, hiddenPlaces: [], publishablePlaceIds: undefined }), ...args, redact)).toMatchObject({ dirty: true, verdict: "places" });
    expect(dirtyAfterImport(render({ body }), ...args, redact)).toMatchObject({ dirty: false, verdict: "identical" });
  });

  it("直書きがあるかを見て、外せる", () => {
    const extra = { dossier: { id: "d" }, locations: [inline] };
    expect(hasInlineLocation(extra, hidden)).toBe(true);
    expect(hasInlineLocation({ locations: [{ name: hidden.name, place_id: hidden.id }] }, hidden)).toBe(false);
    expect(dropExtraLocation(extra, hidden)).toEqual({ dossier: { id: "d" } });
    expect(dropExtraLocation(extra, open)).toBeNull();
    expect(dropExtraLocation(null, open)).toBeNull();
  });

  it("名前・URL・位置を直すとカードも変わり、直したあとでも限定にすれば消せる", () => {
    const before = { ...open, address: "架空県 1-1" };
    const after = { ...before, name: "みんみん亭 本店", googleMapsUrl: "https://maps.app.goo.gl/xyz", latitude: 36.6, address: "架空県 2-2" };
    const old = card(open, false).replace("host: maps.google.com", 'host: maps.google.com\nimage: https://example.com/a.jpg\ndescription: "架空県 1-1"');
    const body = syncCards(`文。\n\n${old}\n\n${card(hidden)}\n`, before, after);
    expect(body).toBe(
      `文。\n\n\`\`\`cardlink\nurl: https://maps.app.goo.gl/xyz\ntitle: "みんみん亭 本店"\nhost: maps.app.goo.gl\ndescription: "架空県 2-2"\nlat: 36.6\nlng: 139.8\nplace_id: p-open\n\`\`\`\n\n${card(hidden)}\n`,
    );
    expect(redactBody(body, [after])).toBe(`文。\n\n${card(hidden)}\n`);
  });
});
