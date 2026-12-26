import type { ArticleTemplate } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { askPreset, dropEmptyParts, emptyParts, filledRows, GUIDE_ROWS, openRows, pressRow, type AskState, type HumanRow } from "./shape-guide";

const KEYS = Object.keys(GUIDE_ROWS) as ArticleTemplate[];
const filled = (t: ArticleTemplate, body: string) => [...filledRows(t, body)];

describe("埋まった行", () => {
  it("何も無い本文・出典の無いメモでは、どの種類も埋まらない", () => {
    for (const t of KEYS) for (const body of ["", "\n\n", "帽子をもらった\n先輩から"]) expect(filled(t, body), t).toEqual([]);
  });

  it("おでかけ: 冒頭・章・箇条書きを別々に見る", () => {
    expect(filled("outing", "二人で映画を観た^[1]。")).toEqual(["lead"]);
    expect(filled("outing", "本記事では坂井新奈のブログでの言及をもとにまとめる。")).toEqual(["lead"]);
    expect(filled("outing", "## 映画\n")).toEqual(["head"]);
    expect(filled("outing", "## \n\n- 出典なし")).toEqual([]);
    expect(filled("outing", "## 映画\n\n章の中の文^[1]\n\n- 観た^[1@12:34]")).toEqual(["head", "list"]);
  });

  it("機械の章の中は数えない", () => {
    expect(filled("item", "## 関連メディア\n\n- 【トーク・画像】x^[1]")).toEqual([]);
    expect(filled("meetgreet", "2026年11月8日、オンラインミート＆グリートが開催された。\n\n## 本人の感想（ブログより）\n\n> いつも\n\n*引用: [x](y)*^[1]\n\n## 関連メディア\n\n- x^[1]")).toEqual([]);
    expect(filled("meetgreet", "開催された。\n\nペアだった^[1]\n\n## 本人の感想（ブログより）")).toEqual(["add"]);
  });

  it("言葉: 状況は 2 つ目の段落、反応は発言の後の段落", () => {
    const [a, b, q, r] = ["ツッコミ^[1]。", "食事のとき^[1]。", "> え？ちいかわ？", "綴っている^[1]。"];
    expect(filled("quote_situational", a)).toEqual(["lead"]);
    expect(filled("quote_situational", `${a}\n\n${q}\n\n${r}`)).toEqual(["lead", "quote", "reaction"]);
    expect(filled("quote_situational", `${a}\n\n${b}\n\n${q}`)).toEqual(["lead", "situation", "quote"]);
  });
});

describe("行を押す", () => {
  const bodies = ["", "\n", "メモ", "メモ1\nメモ2\n", "- 一^[1]", "冒頭^[1]\n\n## 章\n\n- 一^[1]\n\n", "a\n\n> 言葉\n\nb", "開催された。\n\n## 本人の感想（ブログより）\n\n> x\n\n## 関連メディア\n\n- y"];
  const kinds: HumanRow["kind"][] = ["lead", "situation", "head", "list", "quote", "reaction", "add"];

  it("足すのは改行と記号だけ。案内の文は入らず、今ある文字は 1 つも変わらない", () => {
    for (const body of bodies)
      for (const kind of kinds) {
        const e = pressRow(kind, body);
        const next = body.slice(0, e.at) + e.text + body.slice(e.at);
        expect(e.text, `${kind} ${JSON.stringify(body)}`).toMatch(/^\n*(?:## |- |> )?\n*$/);
        expect(next.slice(0, e.at) + next.slice(e.at + e.text.length)).toBe(body);
      }
  });

  const press = (kind: HumanRow["kind"], body: string) => {
    const e = pressRow(kind, body);
    const next = body.slice(0, e.at) + e.text + body.slice(e.at);
    return `${next.slice(0, e.cursor)}|${next.slice(e.cursor)}`;
  };
  it("冒頭は上、箇条書きは続けて、章は空けて下に", () => {
    expect(press("lead", "")).toBe("|");
    expect(press("lead", "メモ")).toBe("|\n\nメモ");
    expect(press("lead", "\n\nメモ")).toBe("|\n\nメモ");
    expect(press("list", "- 一")).toBe("- 一\n- |");
    expect(press("list", "メモ\n")).toBe("メモ\n\n- |\n");
    expect(press("head", "冒頭")).toBe("冒頭\n\n## |");
  });
  it("状況は発言の前、足す文は最初の章の前、機械の章より前", () => {
    expect(press("situation", "a\n\n> 言葉")).toBe("a\n\n|\n\n> 言葉");
    expect(press("add", "開催された。\n\n## 本人の感想（ブログより）\n\n> x")).toBe("開催された。\n\n|\n\n## 本人の感想（ブログより）\n\n> x");
    expect(press("list", "- 一\n\n## 関連メディア\n\n- y")).toBe("- 一\n- |\n\n## 関連メディア\n\n- y");
  });
});

describe("中身の無い見出し", () => {
  it("見出しだけの章・名前の無い見出し・記号だけの行を拾う", () => {
    expect(emptyParts("a\n\n## 映画\n\n- x\n\n## 帰り道\n\n##\n\n- ").map((p) => p.label)).toEqual(["帰り道", "##", "-"]);
    expect(emptyParts("## 親\n\n### 子\n\n文\n\n## 関連メディア\n")).toEqual([]);
    expect(emptyParts("> 一\n>\n> 二")).toEqual([]);
  });
  it("消しても、ほかの行は変わらない。中身が無くなった章も続けて消す", () => {
    expect(dropEmptyParts("a\n\n## 映画\n\n- x\n\n## 帰り道\n\n- \n")).toBe("a\n\n## 映画\n\n- x\n");
    expect(dropEmptyParts("a\n\n## 空\n\n## 章\n\nb")).toBe("a\n\n## 章\n\nb");
    expect(dropEmptyParts("## 前からの空\n\n## 新しい空", (p) => p.label === "新しい空").trim()).toBe("## 前からの空");
  });
});

it("ふぃたんに頼む文は、いまの状態で決まる", () => {
  const base: AskState = { title: "髪質", template: "outing", body: "", selected: false, notes: 0, materials: 2, changed: false };
  const ask = (o: Partial<AskState>) => askPreset({ ...base, ...o });
  expect(ask({})).toBe("この素材で、この形に書いて");
  expect(ask({ materials: 0 })).toBe("「髪質」の話を探して");
  expect(ask({ body: "メモ" })).toBe("メモをこの形に整えて");
  expect(ask({ body: "メモ", template: null })).toBe("メモを整えて");
  expect(ask({ body: "冒頭^[1]" })).toBe("残りをこの形で書いて");
  expect(ask({ body: "冒頭^[1]", changed: true })).toBe("本文をこの形に直して");
  expect(ask({ body: "冒頭^[1]", selected: true })).toBe("選んだ所を整えて");
  expect(ask({ notes: 1, selected: true })).toContain("見返しメモ");
  expect(ask({ body: "開催された。", template: "meetgreet" })).toBe("書き足せることを探して");
  expect(ask({ body: "x^[1]\n\n## 章\n\n- y^[1]" })).toBe("");
});

it("案内の行は公開中の記事の形と合う (例の文がそのまま埋まったと数えられる形)", () => {
  for (const t of KEYS) expect(new Set(GUIDE_ROWS[t].map((r) => r.id)).size).toBe(GUIDE_ROWS[t].length);
  expect(openRows("item", "").map((r) => r.id)).toEqual(["lead", "list"]);
  expect(openRows("quote_blog", "")).toEqual([]);
});
