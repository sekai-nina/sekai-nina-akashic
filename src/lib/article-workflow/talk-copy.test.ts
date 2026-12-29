import { describe, expect, it } from "vitest";
import { detectTalkCopies, MIN_TALK_COPY_CHARS, splitByTalkCopies } from "./talk-copy";

// トークの文はすべて作り物
const talk = { label: "坂井新奈トーク 架空", text: "きょうはね、帰り道で大きな虹を見つけて\nひとりで拍手しちゃったよ🌈" };
const texts = (r: { text: string }[]) => r.map((c) => c.text);

describe("detectTalkCopies", () => {
  it("12 字続けて同じなら見つけ、11 字なら見つけない", () => {
    const source = { label: "t", text: "あいうえおかきくけこさしすせそ" };
    expect(MIN_TALK_COPY_CHARS).toBe(12);
    expect(texts(detectTalkCopies("前あいうえおかきくけこさし後", [source]))).toEqual(["あいうえおかきくけこさし"]);
    expect(detectTalkCopies("前あいうえおかきくけこさ後", [source])).toEqual([]);
  });

  it("自分の文に直してあれば見つけない", () => {
    expect(detectTalkCopies("坂井新奈は帰宅の途中で虹に気づき、一人で手を叩いた^[1]", [talk])).toEqual([]);
  });

  it("改行・脚注・強調・全角半角をはさんだ写しも見つけ、案の文字のまま返す", () => {
    const r = detectTalkCopies("- 坂井新奈は「**大きな虹を見つけて**^[2]ひとりで拍手しちゃった」と話した", [talk]);
    expect(r).toEqual([{ text: "大きな虹を見つけて**^[2]ひとりで拍手しちゃった", label: talk.label }]);
    expect(texts(detectTalkCopies("ＡＢＣのお店で食べたんだよ", [{ label: "t", text: "abcのお店で食べたんだよ" }]))).toHaveLength(1);
  });

  it("離れた 2 か所は別々に、どのトークかを付けて返す", () => {
    const other = { label: "別のトーク", text: "お昼はおにぎりを三つも食べたんだ" };
    const r = detectTalkCopies("帰り道で大きな虹を見つけて、と書いた。また、お昼はおにぎりを三つも食べたらしい", [talk, other]);
    expect(r.map((c) => c.label)).toEqual([talk.label, other.label]);
  });

  it("固有名詞・日付・助詞だけの重なりは除き、ほかの言葉が混じれば除かない", () => {
    const names = ["坂井新奈", "架空野花子", "そらいろ喫茶店"];
    const source = { label: "t", text: "2026年5月3日に架空野花子ちゃんとそらいろ喫茶店でパフェを分けっこ" };
    expect(detectTalkCopies("2026年5月3日に架空野花子ちゃんとそらいろ喫茶店へ行った", [source], { names })).toEqual([]);
    expect(texts(detectTalkCopies("そらいろ喫茶店でパフェを分けっこした", [source], { names }))).toHaveLength(1);
    // 名前を知らなければ除けない
    expect(detectTalkCopies("2026年5月3日に架空野花子ちゃんとそらいろ喫茶店へ行った", [source])).toHaveLength(1);
  });

  it("公開の文にもある重なりは除く。トークにしか無い続きは残す", () => {
    const publicTexts = ["ブログ。帰り道で大きな虹を見つけてうれしかった"];
    expect(detectTalkCopies("帰り道で大きな虹を見つけていた", [talk], { publicTexts })).toEqual([]);
    expect(detectTalkCopies("帰り道で大きな虹を見つけてひとりで拍手しちゃった", [talk], { publicTexts })).toHaveLength(1);
  });

  it("足す前からあった文 (人の本文) の重なりは数えない", () => {
    const body = "帰り道で大きな虹を見つけて、と話した";
    expect(detectTalkCopies(`${body}^[3]\n- 足した行`, [talk], { baseline: body })).toEqual([]);
  });

  describe("URL", () => {
    const url = "https://example.com/diary/detail/70001";
    const withUrl = { label: "t", text: `更新したよ\n${url}\n見てね` };

    it("同じ URL が載っているだけなら写しではない (リンク・裸・続けて 2 本・番号違い)", () => {
      for (const p of [`*引用: [ブログ](${url})*^[1]`, `関連: ${url}`, `![](${url})\n![](${url})`, `[別の回](https://example.com/diary/detail/70002)`]) {
        expect(detectTalkCopies(p, [withUrl])).toEqual([]);
      }
      const two = { label: "t", text: `${url}\nhttps://example.com/b/2` };
      expect(detectTalkCopies(`${url}\nhttps://example.com/b/2`, [two])).toEqual([]);
    });

    it("前か後ろの文まで同じなら、短くても、空白・改行・脚注を変えても見つける", () => {
      expect(texts(detectTalkCopies(`更新したよ ${url}`, [withUrl]))).toEqual([`更新したよ ${url}`]);
      expect(texts(detectTalkCopies(`${url}見てね`, [withUrl]))).toEqual([`${url}見てね`]);
      expect(texts(detectTalkCopies(`本人は\n更新したよ^[2]\n\n${url}\n\n見てね。`, [withUrl]))).toEqual([`更新したよ^[2]\n\n${url}\n\n見てね`]);
    });

    it("URL のほかに文の写しがあれば、文だけを返す", () => {
      const source = { label: "t", text: `${url}\n${talk.text}` };
      expect(texts(detectTalkCopies(`[ブログ](${url})。大きな虹を見つけてひとりで拍手をした`, [source]))).toEqual(["大きな虹を見つけてひとりで拍手"]);
    });

    it("トークの英文を URL に続けて書いても見つける", () => {
      const source = { label: "t", text: `${url} we had so much fun today` };
      expect(detectTalkCopies(`${url}wehadsomuchfuntoday`, [source])).toHaveLength(1);
      expect(detectTalkCopies("https://example.org/wehadsomuchfuntoday", [source])).toHaveLength(1);
    });
  });

  it("絵文字があっても位置がずれない", () => {
    expect(texts(detectTalkCopies("🌈🌈坂井は大きな虹を見つけてひとりで拍手🌈", [talk]))).toEqual(["大きな虹を見つけてひとりで拍手"]);
  });
});

describe("splitByTalkCopies", () => {
  it("重なっている所とそれ以外に分け、つなげると元に戻る", () => {
    const text = "前。写しその一。間。写しその二";
    const parts = splitByTalkCopies(text, [
      { text: "写しその一", label: "a" },
      { text: "無い文", label: "x" },
      { text: "写しその二", label: "b" },
    ]);
    expect(parts.map((p) => p.copy?.label ?? null)).toEqual([null, "a", null, "b"]);
    expect(parts.map((p) => p.text).join("")).toBe(text);
  });
});
