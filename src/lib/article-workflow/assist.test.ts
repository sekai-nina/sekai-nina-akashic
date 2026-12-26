import { describe, expect, it } from "vitest";
import { applyArticleNumbers, buildAssistPrompt, finishAssistText, toAssistCitations } from "./assist";

describe("toAssistCitations", () => {
  it("同じアセットの素材があれば素材の番号に、無ければ E を付ける", () => {
    const map = new Map([[1, 3]]);
    expect(toAssistCitations("焼肉を食べた^[1]。帰りに雨^[2]", map)).toBe("焼肉を食べた^[3]。帰りに雨^[E2]");
  });
});

describe("finishAssistText", () => {
  it("素材に無い番号を落とし、残した E は本文にあった番号だけ残す。使った素材の番号を返す", () => {
    const r = finishAssistText("\n- 食べた^[3]^[9]\n- 雨^[E2]^[E7]  \n", new Set([1, 3]), new Set([2]));
    expect(r).toEqual({ text: "- 食べた^[3]\n- 雨^[E2]", used: [3] });
  });
});

describe("applyArticleNumbers", () => {
  it("素材の番号を記事の番号に、E を元の番号に直す。直せない番号は落とす", () => {
    expect(applyArticleNumbers("a^[3] b^[E2] c^[5]", new Map([[3, 4]]))).toBe("a^[4] b^[2] c");
  });
});

describe("buildAssistPrompt", () => {
  const base = {
    templateLabel: "スナップ",
    articleTitle: "焼肉",
    materialsText: "# 素材\n^[1] ブログ",
    body: "リード\n\nメモ: 焼肉たべた",
    target: "メモ: 焼肉たべた",
    whole: false,
    instruction: "",
    rounds: [],
  };

  it("選んだ部分だけなら本文全体を文脈として渡し、指示が無ければその旨を書く", () => {
    const p = buildAssistPrompt(base);
    expect(p.system).toHaveLength(2);
    expect(p.system[1]).toContain("トークの文は引用しない。何があったかだけを自分の文で書く。");
    expect(p.user).toContain("## 本文全体 (文脈。ここは書き直さない)");
    expect(p.user).toContain("## 整える部分 (人のメモ)\n\nメモ: 焼肉たべた");
    expect(p.user).toContain("(指示なし。メモを記事の文に整える)");
  });

  it("本文全体なら文脈を重ねず、前の案と指示を順に渡す", () => {
    const p = buildAssistPrompt({
      ...base,
      whole: true,
      target: base.body,
      instruction: "もっと短く",
      rounds: [{ instruction: "", result: "坂井新奈は焼肉を食べた^[1]" }],
    });
    expect(p.user).not.toContain("本文全体 (文脈");
    expect(p.user).toContain("## 1 回目にあなたが返した案\n\n坂井新奈は焼肉を食べた^[1]");
    expect(p.user).toContain("## 今回の指示 (前の案を、この指示で直す)\n\nもっと短く");
  });

  it("本文が空なら指示から書く: 文脈・メモの章を出さず、テンプレートのルール文を参考に渡す", () => {
    const p = buildAssistPrompt({ ...base, body: "", target: "", whole: true, instruction: "焼肉の話を中心に", templateRules: "リード 1 文 + 箇条書き" });
    expect(p.user).toContain("## 本文\n\n(まだ空。指示に沿って、素材から本文を書く)");
    expect(p.user).not.toContain("人のメモ");
    expect(p.user).toContain("## 指示\n\n焼肉の話を中心に");
    expect(p.system).toHaveLength(3);
    expect(p.system[2]).toContain("リード 1 文 + 箇条書き");
  });

  it("本文があるときはテンプレートのルール文を渡さない", () => {
    expect(buildAssistPrompt({ ...base, templateRules: "x" }).system).toHaveLength(2);
  });
});

describe("時刻つきの脚注 (^[n@27:39])", () => {
  it("AI への受け渡しと戻しで時刻を残し、見返しメモの番号は動画の出典の時刻にする", () => {
    expect(toAssistCitations("a^[3@27:39] b^[9@1:00]", new Map([[3, 1]]))).toBe("a^[1@27:39] b^[E9@1:00]");
    const done = finishAssistText("x^[1@27:39] y^[E9@1:00] z^[5]", new Set([1, 5]), new Set([9]));
    expect(done.text).toBe("x^[1@27:39] y^[E9@1:00] z^[5]");
    expect(applyArticleNumbers(done.text, new Map<number, number | string>([[1, 3], [5, "4@12:34"]]))).toBe("x^[3@27:39] y^[9@1:00] z^[4@12:34]");
  });
});
