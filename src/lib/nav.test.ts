import { describe, expect, it } from "vitest";
import { NAV_GROUPS, STUDIO_ITEM, isActive, navGroupsFor, pageTitleFor } from "./nav";

describe("メニューの定義", () => {
  it("viewer には検索と「見る」「サイトに出す」だけを出す", () => {
    const groups = navGroupsFor("viewer");
    expect(groups.map((g) => g.key)).toEqual(["pinned", "site", "view"]);
    expect(groups[0].items.map((i) => i.href)).toEqual(["/search"]);
  });

  it("member / admin には全グループを出す", () => {
    expect(navGroupsFor("member")).toBe(NAV_GROUPS);
    expect(navGroupsFor("admin")).toBe(NAV_GROUPS);
  });

  it("同じ URL を 2 回載せない", () => {
    const hrefs = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("作業台は一覧のタブ (記事・進捗) と企画の転送先でも開いている扱い", () => {
    for (const p of ["/studio", "/studio/abc", "/articles", "/articles/x1/edit", "/progress/blog", "/dossiers/abc"]) {
      expect(isActive(STUDIO_ITEM, p)).toBe(true);
    }
    expect(isActive(STUDIO_ITEM, "/studios")).toBe(false);
  });

  it("スマホの上のバーのページ名と戻る", () => {
    expect(pageTitleFor("/gallery", "member")).toEqual({ title: "ギャラリー", nested: false });
    expect(pageTitleFor("/assets/abc", "member")).toEqual({ title: "アセット", nested: true });
    expect(pageTitleFor("/articles", "member")).toEqual({ title: "作業台", nested: false });
    expect(pageTitleFor("/progress/materials/blog", "member")).toEqual({ title: "作業台", nested: false });
    expect(pageTitleFor("/admin/users", "admin")).toEqual({ title: "設定", nested: true });
    expect(pageTitleFor("/nowhere", "member")).toEqual({ title: "Akashic", nested: false });
  });
});
