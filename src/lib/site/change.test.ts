import { expect, it } from "vitest";
import { isOnSiteLevel, siteChangeBetween, siteChangeOf } from "./change";

it("限定・極秘はサイトに出ない", () => {
  expect((["public", "internal", "confidential", "restricted"] as const).map(isOnSiteLevel)).toEqual([true, true, false, false]);
});

it("もともと出ていないものを出さないまま直しても、サイトは変わらない", () => {
  expect(siteChangeBetween(false, false)).toBeNull();
  expect(siteChangeBetween(true, false)).toBe("hide");
  expect(siteChangeBetween(false, true)).toBe("show");
  expect(siteChangeBetween(true, true)).toBe("show");
});

it("知らない `?site=` は無視する", () => {
  expect(siteChangeOf("hide")).toBe("hide");
  expect(siteChangeOf("x")).toBeNull();
  expect(siteChangeOf(["show", "hide"])).toBeNull();
  expect(siteChangeOf(undefined)).toBeNull();
});
