import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {}, prismaInternal: {}, withSession: vi.fn(), withClearance: vi.fn() }));

import { saidHitokoto } from "./article-hitokoto";

/** 確認済みになるのは、頼んだ人がその言葉を「入れて」と言ったときだけ */
describe("saidHitokoto", () => {
  it.each([
    ["ひとことを「一番は餅巾着」にして", "一番は餅巾着"],
    ["ひとことを一番は餅巾着に直して", "一番は餅巾着"],
    ["ひとことは 一番は餅巾着 でお願い", "一番は餅巾着"],
    ["ひとことを C++ が好き に変えて", "C++が好き"],
    ["ひとことをなしにして", ""],
    ["このスナップのひとことを消して", ""],
  ])("言った: %s → %s", (said, value) => expect(saidHitokoto(said, value)).toBe(true));

  it.each([
    ["ひとことの「一番は餅巾着」を短くして", "餅巾着"],
    ["大根と餅巾着、合うほうでひとことを書いて", "餅巾着"],
    ["ひとことを書いて", "一番は餅巾着"],
    ["ひとことの句点を外して書き直して", ""],
  ])("ふぃたんが選んだ: %s → %s", (said, value) => expect(saidHitokoto(said, value)).toBe(false));
});
