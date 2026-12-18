import { describe, expect, it } from "vitest";
import { hasTweetEmbed, insertIntoSection } from "./section-insert";

const apply = (body: string, r: { pos: number; text: string }) => body.slice(0, r.pos) + r.text + body.slice(r.pos);
const Q = "## 本人の感想（ブログより）";
const R = "## ファンによるミーグリレポ";
const M = "## 関連メディア";

describe("insertIntoSection", () => {
  it("章があれば、その章の最後の行の後ろに入れる", () => {
    const body = `導入\n\n${R}\n\nリード\n\n![](https://x.com/a/status/1)\n\n${M}\n\n- x\n`;
    const out = apply(body, insertIntoSection(body, { heading: R }, "![](https://x.com/b/status/2)"));
    expect(out).toBe(`導入\n\n${R}\n\nリード\n\n![](https://x.com/a/status/1)\n\n![](https://x.com/b/status/2)\n\n${M}\n\n- x\n`);
  });
  it("最後の章なら末尾に足す", () => {
    const body = `${Q}\n\n> a\n*引用*^[1]\n`;
    const out = apply(body, insertIntoSection(body, { heading: Q }, "> b"));
    expect(out).toBe(`${Q}\n\n> a\n*引用*^[1]\n\n> b\n`);
  });
  it("章が無ければ、before の見出しの前に見出しと導入文ごと作る", () => {
    const body = `導入\n\n${M}\n\n- x\n`;
    const out = apply(body, insertIntoSection(body, { heading: R, lead: "リード", before: [M] }, "![](u)"));
    expect(out).toBe(`導入\n\n${R}\n\nリード\n\n![](u)\n\n${M}\n\n- x\n`);
  });
  it("before が本文に無ければ末尾に作る", () => {
    const out = apply("導入\n", insertIntoSection("導入\n", { heading: Q, before: [R] }, "> a"));
    expect(out).toBe(`導入\n\n${Q}\n\n> a\n`);
  });
  it("空の本文にも作れる", () => {
    expect(apply("", insertIntoSection("", { heading: Q }, "> a"))).toBe(`${Q}\n\n> a\n`);
  });
  it("### の小見出しは章の区切りにしない", () => {
    const body = `${M}\n\n### トーク\n\n- t\n`;
    const out = apply(body, insertIntoSection(body, { heading: M }, "- u"));
    expect(out).toBe(`${M}\n\n### トーク\n\n- t\n\n- u\n`);
  });
});

describe("hasTweetEmbed", () => {
  it("![] と ![rep] のどちらも拾い、別の ID は拾わない", () => {
    expect(hasTweetEmbed("![](https://x.com/a/status/12)", "12")).toBe(true);
    expect(hasTweetEmbed("![rep](https://twitter.com/a/status/12)", "12")).toBe(true);
    expect(hasTweetEmbed("![](https://x.com/a/status/123)", "12")).toBe(false);
  });
});
