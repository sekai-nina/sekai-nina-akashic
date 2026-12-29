import { describe, expect, it } from "vitest";
import { backAction, popToPath, pushPath, replacePath, type BackStack } from "./back-stack";
import { pageTitleFor } from "./nav";

const open = (...paths: string[]) => paths.reduce<BackStack>(pushPath, { paths: [], at: -1 });
const isList = (p: string) => !pageTitleFor(p, "member").nested;
const back = (s: BackStack, pageBack: string | null, parent = "/articles") => backAction(s, { pageBack, parent, isList });

describe("上の「戻る」の行き先", () => {
  it("一覧から来たら履歴で戻る (条件と位置が残る)", () => {
    expect(back(open("/articles", "/articles/a"), "/articles")).toEqual({ kind: "history" });
    expect(back(open("/search", "/articles/a"), "/articles")).toEqual({ kind: "history" });
    expect(back(open("/dictionary", "/dictionary/w"), "/dictionary?tab=entries")).toEqual({ kind: "history" });
  });

  it("編集は、詳細から来たら履歴で、URL を直接開いたら詳細へ", () => {
    expect(back(open("/articles", "/articles/a", "/articles/a/edit"), "/articles/a")).toEqual({ kind: "history" });
    expect(back(open("/articles/a/edit"), "/articles/a")).toEqual({ kind: "replace", href: "/articles/a" });
  });

  it("別の詳細や編集から来たら、本文の「← 〇〇へ」と同じ所", () => {
    expect(back(open("/articles", "/articles/a", "/articles/a/edit", "/articles/a"), "/articles")).toEqual({ kind: "replace", href: "/articles" });
    expect(back(open("/assets/x", "/entities/e"), "/entities")).toEqual({ kind: "replace", href: "/entities" });
  });

  it("本文に戻るリンクが無い画面は直前へ。直前が無ければ一覧", () => {
    expect(back(open("/entities/e", "/assets/x"), null, "/assets")).toEqual({ kind: "history" });
    expect(back(open("/assets/x"), null, "/assets")).toEqual({ kind: "replace", href: "/assets" });
  });

  it("戻る・進む・置き換えのあとも、直前の画面がずれない", () => {
    const s = popToPath(open("/search", "/assets/x", "/assets/x/edit"), "/assets/x");
    expect(back(s, null, "/assets")).toEqual({ kind: "history" });
    expect(pushPath(s, "/entities/e").paths).toEqual(["/search", "/assets/x", "/entities/e"]);
    expect(popToPath(open("/search"), "/gallery")).toEqual({ paths: ["/gallery"], at: 0 });
    // 直接開いた編集 → 詳細 → 一覧 と上がれる (編集へ戻って行き来しない)
    expect(back(replacePath(open("/assets/x/edit"), "/assets/x"), null, "/assets")).toEqual({ kind: "replace", href: "/assets" });
  });
});
