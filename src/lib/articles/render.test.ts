import { describe, expect, it } from "vitest";
import { renderArticleBody } from "./render";

// 公開サイトがクライアント JS でしている変換をサーバー側で揃えたもの
describe("renderArticleBody: 公開サイトと見た目を揃える変換", () => {
  it("脚注は公開サイトと同じ class と [n] 表記", async () => {
    const html = await renderArticleBody("本文^[3]");
    expect(html).toContain('<sup class="footnote-ref"><a class="footnote-link" href="#src-3" data-source-no="3">[3]</a></sup>');
  });

  it("時刻つきの脚注 ^[n@27:39] は同じ [n] で、出典のその時刻を指す", async () => {
    const html = await renderArticleBody("本文^[3@27:39]。後で^[3@1:02:03]");
    expect(html).toContain('href="#src-3-t1659" data-source-no="3" data-at="1659" title="27:39">[3]</a>');
    expect(html).toContain('data-at="3723"');
  });

  it("wikilink は internal-link / broken-link を併せ持つ", async () => {
    const html = await renderArticleBody("[[ある記事]] と [[無い記事]]", { wikilinks: new Map([["ある記事", "abc"]]) });
    expect(html).toContain('<a class="wikilink internal-link" href="/articles/abc">ある記事</a>');
    expect(html).toContain('class="wikilink wikilink-missing broken-link"');
  });

  it("表のセルの - 行は箇条書きになる", async () => {
    const md = "| # | 補足 |\n| - | - |\n| 1 | - あ<br>- い |\n| 2 | ふつう |\n";
    const html = await renderArticleBody(md);
    expect(html).toContain("<td><ul><li>あ</li><li>い</li></ul></td>");
    expect(html).toContain("<td>ふつう</td>");
  });

  it("出典と同じ URL のリンクに source-ref-link を付ける", async () => {
    const html = await renderArticleBody("[A](https://ex/a) [B](https://ex/b)", { sourceUrls: ["https://ex/a", null] });
    expect(html).toContain('<a href="https://ex/a" class="source-ref-link">A</a>');
    expect(html).toContain('<a href="https://ex/b">B</a>');
  });
});

describe("renderArticleBody: 聖地のカードの地図サムネイル", () => {
  const card = (extra: string) =>
    ["```cardlink", "url: https://maps.app.goo.gl/x", 'title: "リズラボキッチン"', "host: maps.app.goo.gl", extra, "```"].join("\n");

  it("lat / lng があればピン付きの地図を出し、タイルの位置はサニタイズを通る", async () => {
    const html = await renderArticleBody(card("lat: 35.6595\nlng: 139.7005"));
    expect(html).toContain('class="cardlink-image cardlink-map"');
    expect(html).toContain('<span class="cardlink-pin"></span>');
    expect(html).toMatch(/<img src="https:\/\/tile\.openstreetmap\.org\/16\/\d+\/\d+\.png" alt="" class="cardlink-tile" loading="lazy" style="left:-?\d+px;top:-?\d+px">/);
  });

  it("写真 (image) があれば地図より写真。住所 (description) をタイトルの下に出す", async () => {
    const html = await renderArticleBody(card('lat: 35.6\nlng: 139.7\nimage: https://lh3.googleusercontent.com/p=w900\ndescription: "〒150-0001 東京都渋谷区"'));
    expect(html).toContain('<div class="cardlink-image"><img src="https://lh3.googleusercontent.com/p=w900" alt="" loading="lazy"></div>');
    expect(html).not.toContain("cardlink-map");
    expect(html).toContain('<div class="cardlink-description">〒150-0001 東京都渋谷区</div>');
  });

  it("座標が無い・壊れているカードは画像なしのまま", async () => {
    for (const extra of ["", "lat: abc\nlng: 139.7", "lat: 35.6"]) {
      const html = await renderArticleBody(card(extra));
      expect(html).toContain('class="cardlink"');
      expect(html).not.toContain("cardlink-map");
    }
  });

  it("本文の生 HTML の style は left / top の形以外落とす", async () => {
    const html = await renderArticleBody('<img src="https://ex/a.png" style="position:fixed;inset:0">\n\n<p style="left:1px;top:1px">x</p>');
    expect(html).not.toContain("position:fixed");
    expect(html).not.toContain("style=");
  });
});

describe("renderArticleBody: ほぼ確定の訪問のカード (#333)", () => {
  const card = ["```cardlink", "url: https://maps.app.goo.gl/x", 'title: "神社"', "host: maps.app.goo.gl", "place_id: p1", "```"].join("\n");

  it("locations で likely の聖地のカードに印を付け、カードの下に理由を出す", async () => {
    const html = await renderArticleBody(card, {
      locations: [{ place_id: "p1", certainty: "likely", certainty_note: "おみくじを引いたとだけ <b>" }],
    });
    expect(html).toContain('<div class="cardlink-group">');
    expect(html).toContain('<div class="cardlink-meta"><span class="cardlink-certainty">ほぼ確定</span>');
    expect(html).toContain('<div class="cardlink-certainty-note"><span class="cardlink-certainty">ほぼ確定</span>おみくじを引いたとだけ &#x3C;b></div>');
  });

  it("確定・locations に無い聖地・place_id の無いカードは印なし", async () => {
    for (const locations of [[{ place_id: "p1" }], [{ place_id: "p2", certainty: "likely" }], []]) {
      const html = await renderArticleBody(card, { locations });
      expect(html).not.toContain("cardlink-certainty");
    }
  });

  it("理由が無ければ印だけ (カードの下の行は出さない)", async () => {
    const html = await renderArticleBody(card, { locations: [{ place_id: "p1", certainty: "likely" }] });
    expect(html).toContain('<span class="cardlink-certainty">ほぼ確定</span>');
    expect(html).not.toContain("cardlink-certainty-note");
  });
});


describe("renderArticleBody: X の投稿", () => {
  const X = "![](https://x.com/mihon/status/1)";
  /** 投稿を ■ に置き換えて、周りの形だけを見る */
  const shape = async (md: string) => (await renderArticleBody(md)).replace(/<blockquote class="twitter-tweet">.*?<\/blockquote>/g, "■").replace(/\n/g, "");

  it("空行を入れずに続けて書いても、空けて書いたときと同じ形 (投稿の下に空の 1 行を作らない)", async () => {
    expect(await shape(`まえ\n\n${X}\n\nあと`)).toBe("<p>まえ</p>■<p>あと</p>");
    expect(await shape(`まえ\n${X}\nあと\n続き`)).toBe("<p>まえ</p>■<p>あと<br>続き</p>");
    expect(await shape(`まえ  \n${X}  \nあと`)).toBe("<p>まえ</p>■<p>あと</p>");
    expect(await shape(`${X}\n　字下げ`)).toBe("■<p>　字下げ</p>");
  });

  it("続けて並べても、文の途中でも、前後の文は段落のまま", async () => {
    expect(await shape(`${X}\n${X}`)).toBe("■■");
    expect(await shape(`まえ ${X} **あと**`)).toBe("<p>まえ</p>■<p><strong>あと</strong></p>");
    expect(await shape(`- 行\n  ${X}\n  続き`)).toBe("<ul><li>行■続き</li></ul>");
  });
});

describe("アプリ「ミトレル」の紹介カード", () => {
  const URL = "https://sekai-nina.github.io/meetrail-site/";
  const CARD = `![](${URL})`;
  const count = (html: string) => html.split('class="meetrail-card"').length - 1;

  it("1 行だけ書くとカードになり、サニタイズを通っても、画像・リンク・大きさが欠けない", async () => {
    for (const md of [CARD, `![](${URL.slice(0, -1)})`]) {
      const html = await renderArticleBody(md);
      expect(count(html)).toBe(1);
      expect([...html.matchAll(/<img ([^>]*)>/g)].map((m) => m[1])).toEqual([
        'class="meetrail-icon" src="/meetrail-icon.webp" alt="" width="52" height="52" loading="lazy"',
        ...["plan", "soldout", "report", "record"].map((n) => expect.stringMatching(new RegExp(`^src="/meetrail/${n}\\.webp" alt="[^"]+" width="450" height="978" loading="lazy"$`))),
        'src="/app-store-badge-ja.svg" alt="App Store でダウンロード" width="109" height="40" loading="lazy"',
        'src="/google-play-badge-ja.png" alt="Google Play で手に入れよう" width="136" height="40" loading="lazy"',
      ]);
      expect([...html.matchAll(/<a class="meetrail-link" href="([^"]+)" target="_blank" rel="noopener noreferrer">/g)].map((m) => m[1])).toEqual([
        "https://apps.apple.com/jp/app/id6763825934",
        "https://play.google.com/store/apps/details?id=com.sekainina.meetgreet",
        URL,
      ]);
    }
  });

  it("続けて書いた前後の文は、それぞれの段落になる", async () => {
    const html = await renderArticleBody(`まえ\n${CARD}\nあと\n続き`);
    expect(html).toMatch(/^<p>まえ<\/p>\s*<div class="meetrail-card">[\s\S]*<\/div>\s*<p>あと<br>\s*続き<\/p>$/);
  });

  it("リンク・文の途中・下のページは、カードにしない", async () => {
    for (const md of [`[ミトレル](${URL})`, URL, `文 ${CARD}`, `![](${URL}sellout-table.html)`]) expect(count(await renderArticleBody(md))).toBe(0);
  });

  it("公式サイトが出典にあっても、カードのリンクは出典の印にしない", async () => {
    const html = await renderArticleBody(`${CARD}\n\n[公式](${URL})`, { sourceUrls: [URL] });
    expect(html.match(/source-ref-link/g)).toHaveLength(1);
  });

  it("お知らせではカードにしない (/news には CSS も画像の場所も無い)", async () => {
    expect(count(await renderArticleBody(CARD, { announcement: true }))).toBe(0);
  });
});
