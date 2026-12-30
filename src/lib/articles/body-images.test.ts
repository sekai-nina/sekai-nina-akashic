import { describe, expect, it } from "vitest";
import { figureMarkdown, findFigures, imageSpot, insertBlock, moveFigure, placedImageOf, removeFigure, smallImageUrl, spaceFigures, withCaption, type BodyChange } from "./body-images";
import { renderArticleBody } from "./render";

const U = "https://img.example.com/articles/u/0123abcd.webp";
const OLD = "https://old.example.com/a.png";
const apply = (body: string, c: BodyChange) => body.slice(0, c.from) + c.insert + body.slice(c.to);
const put = (body: string, pos: number, block = figureMarkdown(U)) => {
  const r = insertBlock(body, imageSpot(body, pos), block);
  return { body: apply(body, r.change), cursor: r.cursor };
};

describe("findFigures", () => {
  it("画像だけの行と、次の行の斜体を 1 つの図にする", () => {
    const body = `前\n\n![犬](${U})\n*白い犬*\n\n![](${OLD})\n後`;
    expect(findFigures(body)).toEqual([
      { from: 3, to: body.indexOf("*\n\n!") + 1, url: U, alt: "犬", caption: "白い犬" },
      { from: body.indexOf(`![](${OLD}`), to: body.indexOf("\n後"), url: OLD, alt: "", caption: "" },
    ]);
  });

  it("文の中の画像・引用の中・コードの囲み・埋め込みは図にしない", () => {
    for (const body of [`犬 ![](${U})`, `> ![](${U})`, "```\n![](" + U + ")\n```", "![](https://x.com/a/status/1)", "![](https://sekai-nina.github.io/meetrail-site/)", "![](https://www.youtube.com/watch?v=a)", "![[a.png]]"]) {
      expect(findFigures(body)).toEqual([]);
    }
  });

  it("太字の行・斜体が 2 つある行は、説明にしない", () => {
    for (const line of ["**太字**", "*a* と *b*", "* 箇条書き", "文"]) expect(findFigures(`![](${U})\n${line}`)[0].caption).toBe("");
  });
});

describe("説明", () => {
  it.each(["白い犬", "5 * 3 と *星*", "<b>太字</b>", "©[公式ブログ](https://example.com/a)より引用", "「題」（2026年）", "a [b] c", "末尾の \\"])("%s は、書いて読んでも同じで、サイトで図になる", async (caption) => {
    const md = figureMarkdown(U, caption);
    const [f] = findFigures(md);
    expect(f.to).toBe(md.length);
    expect(f.caption).toBe(caption.replace(/[ \\]+$/, ""));
    expect(withCaption(f, f.caption)).toBe(md);
    expect(await renderArticleBody(md)).toContain("figcaption");
  });

  it("空にすると説明の行ごと消える。人が付けた alt は残す", () => {
    expect(withCaption(findFigures(figureMarkdown(U, "犬"))[0], " ")).toBe(`![](${U})`);
    expect(withCaption(findFigures(`![別の文](${U})\n*犬*`)[0], "猫")).toBe(`![別の文](${U})\n*猫*`);
  });
});

describe("入れる所", () => {
  const F = `![](${U})`;
  it("文の途中なら、その行の下。行の頭なら、その行の上。空行なら、そこ", () => {
    expect(put("一\n\n二", 1).body).toBe(`一\n\n${F}\n\n二`);
    expect(put("一二\n\n三", 1).body).toBe(`一二\n\n${F}\n\n三`);
    expect(put("一\n\n二", 3).body).toBe(`一\n\n${F}\n\n二`);
    expect(put("一\n\n\n\n二", 3).body).toBe(`一\n\n${F}\n\n二`);
    expect(put("二", 0).body).toBe(`${F}\n\n二`);
    expect(put("", 0)).toEqual({ body: `${F}\n\n`, cursor: F.length + 2 });
    expect(put("一\n", 2)).toEqual({ body: `一\n\n${F}\n\n`, cursor: F.length + 5 });
  });

  it("表・コードの囲み・図は割らずに、その下", () => {
    expect(put("| a |\n| - |\n| b |\n文", 8).body).toBe(`| a |\n| - |\n| b |\n\n${F}\n\n文`);
    expect(put("```\na\n\nb\n```\n文", 5).body).toBe("```\na\n\nb\n```\n\n" + `${F}\n\n文`);
    const fig = `![](${OLD})\n*犬*`;
    expect(put(`${fig}\n\n文`, fig.indexOf("*")).body).toBe(`${fig}\n\n${F}\n\n文`);
  });
});

describe("動かす・消す", () => {
  const F = `![](${U})\n*犬*`;
  const body = `## 見出し\n一\n二\n\n${F}\n\n\`\`\`\na\n\nb\n\`\`\`\n三`;
  const fig = (b: string) => findFigures(b)[0];
  const move = (b: string, dir: -1 | 1) => {
    const r = moveFigure(b, fig(b), dir);
    if (!r) return null;
    const next = apply(b, r.change);
    expect(fig(next).from).toBe(r.at);
    return next;
  };

  it("段落・見出し・コードの囲みを 1 つずつ越える", () => {
    const up = move(body, -1)!;
    expect(up).toBe(`## 見出し\n${F}\n\n一\n二\n\n\`\`\`\na\n\nb\n\`\`\`\n三`);
    expect(move(up, -1)).toMatch(/^!\[\]\([^)]*\)\n\*犬\*\n\n## 見出し\n\n一/);
    expect(move(move(up, -1)!, -1)).toBeNull();
    const down = move(body, 1)!;
    expect(down).toBe(`## 見出し\n一\n二\n\n\`\`\`\na\n\nb\n\`\`\`\n\n${F}\n三`);
    expect(move(down, 1)!.endsWith(`三\n\n${F}`)).toBe(true);
    expect(move(move(down, 1)!, 1)).toBeNull();
  });

  it("消すと、前後の文は 1 行空けて残る", () => {
    expect(apply(`一\n\n${F}\n\n二`, removeFigure(`一\n\n${F}\n\n二`, fig(`一\n\n${F}\n\n二`)))).toBe("一\n\n二");
    expect(apply(`${F}\n\n二`, removeFigure(`${F}\n\n二`, fig(`${F}\n\n二`)))).toBe("二");
    expect(apply(`一\n\n${F}`, removeFigure(`一\n\n${F}`, fig(`一\n\n${F}`)))).toBe("一\n");
  });
});

describe("spaceFigures", () => {
  it("置いた画像のすぐ前後に書いた文を、図から離す。もう空いていれば同じ", () => {
    const F = `![](${U})\n*犬*`;
    expect(spaceFigures(`一\n${F}\n二`)).toBe(`一\n\n${F}\n\n二`);
    for (const b of [`一\n\n${F}\n\n二`, F, `一\n![](${OLD})\n二`, "文だけ"]) expect(spaceFigures(b)).toBe(b);
    // 画像の下にカーソルを置くと付く空行は残さない。前からの画像は触らない
    expect(spaceFigures(`${F}\n\n`)).toBe(F);
    expect(spaceFigures(`![](${OLD})\n`)).toBe(`![](${OLD})\n`);
    expect(spaceFigures(`${F}\n${F}`)).toBe(`${F}\n\n${F}`);
  });
});

it("置いた画像の URL を見分ける", () => {
  expect(placedImageOf(U)).toEqual({ kind: "device" });
  expect(placedImageOf("http://127.0.0.1:5000/r2/articles/a/asset1/0f.webp")).toEqual({ kind: "asset", assetId: "asset1" });
  expect(placedImageOf(OLD)).toBeNull();
  expect(smallImageUrl(U)).toBe("https://img.example.com/articles/u/0123abcd-s.webp");
  expect(smallImageUrl(OLD)).toBe(OLD);
});
