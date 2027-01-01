import { describe, expect, it } from "vitest";
import { NAV_GROUPS, STUDIO_ITEM, isActive, navGroupsFor, pageTitleFor } from "./nav";

describe("メニューの定義", () => {
  it("viewer には検索と「見る」「サイトに出す」だけを出す", () => {
    const groups = navGroupsFor("viewer");
    expect(groups.map((g) => g.key)).toEqual(["pinned", "view", "site"]);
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

  it("作業台は一覧のタブ (記事・記事化) と企画の転送先でも開いている扱い", () => {
    for (const p of ["/studio", "/studio/abc", "/articles", "/articles/x1/edit", "/progress/blog", "/dossiers/abc"]) {
      expect(isActive(STUDIO_ITEM, p)).toBe(true);
    }
    expect(isActive(STUDIO_ITEM, "/studios")).toBe(false);
  });

  it("見返す (ブログ・トーク・番組・ライブのタブ) と、ライブの記事作りの一覧は、別の項目として開いている扱い", () => {
    const open = (p: string) => navGroupsFor("member").flatMap((g) => g.items.filter((i) => isActive(i, p)).map((i) => i.label));
    for (const p of ["/look-back", "/look-back/blog", "/look-back/blog/read", "/look-back/talk", "/look-back/talk/read", "/look-back/more", "/watch", "/watch/hinaai", "/watch/hinaai/a1", "/lives", "/lives/abc/watch"]) expect(open(p)).toEqual(["見返す"]);
    expect(open("/watching")).toEqual([]);
    for (const p of ["/lives/work", "/lives/new", "/lives/abc", "/lives/abc/frames"]) expect(open(p)).toEqual(["ライブの記事"]);
    expect(pageTitleFor("/lives/abc", "member")).toEqual({ title: "ライブの記事", nested: true, parent: "/lives/work" });
    expect(pageTitleFor("/lives/abc/watch", "member")).toEqual({ title: "見返す", nested: true, parent: "/lives" });
    expect(pageTitleFor("/lives/work", "member")).toMatchObject({ title: "ライブの記事", nested: false });
    // タブで行き来する一覧は、どれも「戻る」を出さない
    for (const p of ["/look-back", "/look-back/blog", "/look-back/talk", "/look-back/more", "/watch", "/lives"]) expect(pageTitleFor(p, "member")).toMatchObject({ title: "見返す", nested: false });
    expect(pageTitleFor("/look-back/blog/read", "member")).toEqual({ title: "見返す", nested: true, parent: "/look-back/blog" });
    expect(pageTitleFor("/look-back/talk/read", "member")).toEqual({ title: "見返す", nested: true, parent: "/look-back/talk" });
    expect(pageTitleFor("/look-back/talk/day/2026-08-15", "member")).toEqual({ title: "見返す", nested: true, parent: "/look-back/talk" });
    expect(pageTitleFor("/watch/tv/a1", "viewer")).toEqual({ title: "見返す", nested: true, parent: "/watch" });
    expect(navGroupsFor("viewer").flatMap((g) => g.items.map((i) => i.href))).toContain("/look-back");
  });

  it("スマホの上のバーのページ名と戻る", () => {
    expect(pageTitleFor("/gallery", "member")).toMatchObject({ title: "ギャラリー", nested: false });
    expect(pageTitleFor("/assets/abc", "member")).toEqual({ title: "アセット", nested: true, parent: "/assets" });
    expect(pageTitleFor("/articles", "member")).toMatchObject({ title: "作業台", nested: false });
    expect(pageTitleFor("/progress/blog", "member")).toMatchObject({ title: "作業台", nested: false });
    expect(pageTitleFor("/admin/users", "admin")).toEqual({ title: "設定", nested: true, parent: "/admin" });
    expect(pageTitleFor("/nowhere", "member")).toMatchObject({ title: "Akashic", nested: false });
    // メニューに無い画面でも「戻る」は出す (本文の「← 〇〇へ」はスマホでは隠れる)
    for (const p of ["/articles/a", "/entities/e", "/songs/s", "/dossiers/d/article"]) expect(pageTitleFor(p, "viewer").nested).toBe(true);
  });
});
