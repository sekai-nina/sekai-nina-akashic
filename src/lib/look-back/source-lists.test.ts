import { describe, expect, it } from "vitest";
import { MATERIAL_SOURCE_KEYS } from "@/lib/clip-progress/material-items";
import { watchGroup } from "@/lib/watch/groups";
import { moreKind } from "./more";
import { SOURCE_LISTS } from "./source-lists";

describe("収集元の一覧", () => {
  it("どの収集元にも、実際にある一覧が決まっている", () => {
    expect(Object.keys(SOURCE_LISTS).sort()).toEqual([...MATERIAL_SOURCE_KEYS].sort());
    for (const href of Object.values(SOURCE_LISTS)) {
      const [, top, kind, item] = href.split("/");
      expect(top === "watch" ? !!watchGroup(kind) : kind === "more" ? !!moreKind(item) : ["blog", "talk"].includes(kind), href).toBe(true);
    }
  });
});
