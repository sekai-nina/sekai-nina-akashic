import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { formatChange, type FormatKind } from "./markdown-editor";

const run = (doc: string, from: number, to: number, kind: FormatKind) => {
  const s = EditorState.create({ doc, selection: { anchor: from, head: to } });
  const next = s.update(formatChange(s, kind)).state;
  return { doc: next.doc.toString(), from: next.selection.main.from, to: next.selection.main.to };
};

describe("本文の書式のボタン", () => {
  it("見出し・引用は行の頭に付き、もう一度で外れる", () => {
    const a = run("一行目\n二行目", 5, 5, "heading");
    expect(a).toEqual({ doc: "一行目\n## 二行目", from: 8, to: 8 });
    expect(run(a.doc, a.from, a.to, "heading").doc).toBe("一行目\n二行目");
    expect(run("一行目\n二行目", 0, 6, "quote").doc).toBe("> 一行目\n> 二行目");
  });
  it("空の行では、記号の後ろから書ける", () => {
    expect(run("", 0, 0, "heading")).toEqual({ doc: "## ", from: 3, to: 3 });
  });
  it("太字は選んだ文字を囲み、もう一度で外れる。選んでいなければ間に書ける", () => {
    const a = run("あいう", 1, 2, "bold");
    expect(a).toEqual({ doc: "あ**い**う", from: 3, to: 4 });
    expect(run(a.doc, a.from, a.to, "bold").doc).toBe("あいう");
    expect(run(a.doc, 1, 6, "bold").doc).toBe("あいう");
    // かぎかっこ・句点は外に置く。段落をまたいで選んだら、段落ごとに囲む
    expect(run("これは「すごい」と", 3, 8, "bold").doc).toBe("これは「**すごい**」と");
    expect(run("- 一つ。\n\n二つ", 0, 9, "bold").doc).toBe("- **一つ**。\n\n**二つ**");
    expect(run("あ", 1, 1, "bold")).toEqual({ doc: "あ****", from: 3, to: 3 });
  });
});
