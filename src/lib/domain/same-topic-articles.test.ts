import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { matchSameTopic, topicKeyword, type SameTopicCandidate } from "./same-topic-articles";

const c = (id: string, title: string, tags: string[] = []): SameTopicCandidate => ({
  id,
  shortId: id,
  title,
  type: "attribute",
  tags,
  draft: false,
  dossierId: null,
});

describe("topicKeyword", () => {
  it("企画の題から話題の語を取る", () => {
    expect(topicKeyword("「ボウリング」の記事")).toBe("ボウリング");
    expect(topicKeyword("方向音痴のスナップ")).toBe("方向音痴");
    expect(topicKeyword("ボウリング")).toBe("ボウリング");
  });
});

describe("matchSameTopic", () => {
  const all = [c("a", "ボウリング"), c("b", "ボウリングのスコア"), c("c", "犬"), c("d", "方向音痴", ["高井俐香"]), c("e", "")];

  it("題の部分一致 (どちら向きも) を拾う", () => {
    expect(matchSameTopic(["ボウリング"], [], all, null).map((r) => r.id)).toEqual(["a", "b"]);
    expect(matchSameTopic(["ボウリングが好き"], [], all, null).map((r) => r.id)).toEqual(["a"]);
  });

  it("1 文字の題は語と完全一致のときだけ。1 文字の語では探さない", () => {
    expect(matchSameTopic(["犬の散歩"], [], all, null)).toEqual([]);
    expect(matchSameTopic(["犬"], [], all, null)).toEqual([]);
  });

  it("タグの重なりでも拾い、題の一致を先に並べる", () => {
    const r = matchSameTopic(["ボウリング"], ["高井俐香"], all, null);
    expect(r.map((x) => x.id)).toEqual(["a", "b", "d"]);
    expect(r[2]).toMatchObject({ titleMatch: false, sharedTags: ["高井俐香"] });
  });

  it("よく使われるタグ 1 つだけの重なりと、一覧の記事は出さない", () => {
    const many = Array.from({ length: 10 }, (_, i) => c(`f${i}`, `家族の話${i}`, ["家族"]));
    const list = c("l", "【1年目】ブログ一覧", ["高井俐香"]);
    expect(matchSameTopic(["父"], ["家族"], [...many, list], null)).toEqual([]);
    expect(matchSameTopic([], ["家族", "高井俐香"], [...many, list, c("x", "旅行", ["家族", "高井俐香"])], null).map((r) => r.id)).toEqual(["x"]);
  });

  it("今の記事は出さない", () => {
    expect(matchSameTopic(["ボウリング"], [], all, "a").map((r) => r.id)).toEqual(["b"]);
  });
});
