import { describe, expect, it } from "vitest";
import { parseWatched } from "./last-watched";

describe("前に開いた動画の控え", () => {
  it("検索の画面にあった頃の、番号だけの形を引き継ぐ", () => {
    expect(parseWatched('["a","b"]')).toEqual([{ id: "a", at: 0, t: 0 }, { id: "b", at: 0, t: 0 }]);
  });
  it("今の形と、壊れた値", () => {
    expect(parseWatched('[{"id":"a","at":12,"t":5},{"id":"b","at":-3},{"at":1},null,5]')).toEqual([{ id: "a", at: 12, t: 5 }, { id: "b", at: 0, t: 0 }]);
    for (const raw of [null, "", "{", '"a"', "{}"]) expect(parseWatched(raw)).toEqual([]);
  });
});
