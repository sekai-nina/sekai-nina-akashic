import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({
  withClearance: (_: string, fn: (tx: unknown) => unknown) => fn({ $queryRaw: query }),
}));

import { listWatchEpisodes } from "./watch-episodes";

const row = (id: string, title: string, date: string) => ({ id, title, canonicalDate: new Date(`${date}T00:00:00Z`), storageKey: `drive-${id}`, thumbnailUrl: null });

describe("listWatchEpisodes", () => {
  beforeEach(() => query.mockReset());

  it("番組ごとの新しい回と、放送日の新しい順の一覧を返す。回番号の無い動画とほかの番組は出さない", async () => {
    query.mockResolvedValue([
      row("m395", "まだまだ！日向坂で会いましょう 【26/12/28配信】#395", "2026-12-28"),
      row("h395", "日向坂で会いましょう【後半】#395", "2026-12-28"),
      row("cm", "『日向坂で会いましょう』第四弾の告知", "2026-12-22"),
      row("h394", "日向坂で会いましょう【前半】#394", "2026-12-21"),
      row("n1", "日向坂になりましょう【初回】#1", "2026-12-20"),
      row("m393", "まだまだ！日向坂で会いましょう【延長戦】#393", "2026-12-14"),
    ]);
    const { latest, episodes } = await listWatchEpisodes("internal");
    expect(latest.map((e) => [e.showName, e.assetId, e.subtitle])).toEqual([
      ["日向坂で会いましょう", "h395", "後半"],
      ["まだまだ！日向坂で会いましょう", "m395", "12/28 配信の回"],
    ]);
    expect(episodes.map((e) => e.assetId)).toEqual(["h395", "m395", "h394", "m393"]);
    expect(episodes[0]).toMatchObject({ driveFileId: "drive-h395", show: "ひなあい", episode: 395, date: "2026-12-28" });
  });

  it("見える回が無ければ空", async () => {
    query.mockResolvedValue([]);
    expect(await listWatchEpisodes("public")).toEqual({ latest: [], episodes: [] });
  });
});
