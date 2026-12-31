import { describe, expect, it } from "vitest";
import { authorError, cleanAuthor, collectAuthors, isColumnWithoutAuthor, readAuthor, withAuthor } from "./author";

const others = { og_image: "/og.png", dossier: { id: "d1" }, related: ["別の記事"] };

describe("コラムの著者", () => {
  it("無い・null・空は「入っていない」", () => {
    for (const extra of [null, {}, { author: null, author_icon: null }, { author: " " }, []]) expect(readAuthor(extra)).toBeNull();
    expect(readAuthor({ author: "ただ", author_icon: null })).toEqual({ name: "ただ", icon: null });
  });
  it("著者とアイコンだけを差し替え、ほかの値は残す", () => {
    const next = withAuthor(others, { name: "ただ", icon: "/a.webp" });
    expect(next).toEqual({ ...others, author: "ただ", author_icon: "/a.webp" });
    expect(withAuthor(next, { name: "新しい人", icon: null })).toEqual({ ...others, author: "新しい人" });
    expect(withAuthor(next, null)).toEqual(others);
  });
  it("使われている著者を多い順に、アイコンのあるほうで 1 つにまとめる", () => {
    expect(collectAuthors([{ author: "乙", author_icon: "/b.webp" }, { author: "甲" }, { author: "甲", author_icon: "/a.webp" }, { author: null }, null])).toEqual([
      { name: "甲", icon: "/a.webp" },
      { name: "乙", icon: "/b.webp" },
    ]);
  });
  it("名前を 1 行にそろえ、長すぎるものを断る", () => {
    expect(cleanAuthor(" 見本\n の　人\u0000 ")).toBe("見本 の 人");
    expect(authorError("あ".repeat(30))).toBeNull();
    expect(authorError("あ".repeat(31))).toContain("30 字");
  });
  it("著者が空と知らせるのはコラムだけ", () => {
    expect(isColumnWithoutAuthor({ type: "column", frontmatterExtra: others })).toBe(true);
    expect(isColumnWithoutAuthor({ type: "column", frontmatterExtra: { author: "ただ" } })).toBe(false);
    expect(isColumnWithoutAuthor({ type: "item", frontmatterExtra: {} })).toBe(false);
  });
});
