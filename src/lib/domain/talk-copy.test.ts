import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx } = vi.hoisted(() => ({
  tx: { asset: { findMany: vi.fn() }, entity: { findMany: vi.fn() }, song: { findMany: vi.fn() }, $queryRaw: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ withClearance: (_c: string, fn: (t: typeof tx) => unknown) => fn(tx) }));

import { findTalkCopies, talkTextsOf } from "./talk-copy";

const user = { clearance: "internal" };
const PHRASE = "帰り道で大きな虹を見つけて拍手した";
const row = (title: string, kind: string, url: string | null, textType: string, content = PHRASE) => ({
  title,
  sourceRecords: [{ sourceKind: kind, title: "", url }],
  texts: [{ textType, content }],
});

beforeEach(() => {
  vi.clearAllMocks();
  tx.entity.findMany.mockResolvedValue([]);
  tx.song.findMany.mockResolvedValue([]);
  tx.$queryRaw.mockResolvedValue([]);
});

describe("findTalkCopies", () => {
  it("渡したアセットのうちトークの本文と突き合わせる", async () => {
    tx.asset.findMany.mockResolvedValue([row("架空トーク", "other", null, "message_body")]);
    expect(await findTalkCopies(user, `「${PHRASE}」`, { assetIds: ["a", "a"] })).toEqual([{ text: PHRASE, label: "架空トーク" }]);
    expect(tx.asset.findMany.mock.calls[0][0].where).toEqual({ id: { in: ["a"] } });
  });

  it("ブログの写しは見ない。同じ文がブログにもあれば除く", async () => {
    const blog = row("架空ブログ", "url", "https://example.com/1", "body");
    tx.asset.findMany.mockResolvedValue([blog]);
    expect(await findTalkCopies(user, PHRASE, { assetIds: ["b"] })).toEqual([]);
    tx.asset.findMany.mockResolvedValue([blog, row("架空トーク", "other", null, "message_body")]);
    expect(await findTalkCopies(user, PHRASE, { assetIds: ["a", "b"] })).toEqual([]);
  });

  it("渡していない公開の文にある重なりと、固有名詞だけの重なりも除く", async () => {
    tx.asset.findMany.mockResolvedValue([row("架空トーク", "other", null, "message_body")]);
    tx.$queryRaw.mockResolvedValue([{ content: `公開のブログ。${PHRASE}。` }]);
    expect(await findTalkCopies(user, PHRASE, { assetIds: ["a"] })).toEqual([]);

    const name = "とてもながい架空の番組の名前";
    tx.$queryRaw.mockResolvedValue([]);
    tx.asset.findMany.mockResolvedValue([row("架空トーク", "other", null, "message_body", `${name}みてね`)]);
    tx.entity.findMany.mockResolvedValue([{ canonicalName: "番組", aliases: [name] }]);
    expect(await findTalkCopies(user, `${name}に出演した`, { assetIds: ["a"] })).toEqual([]);
  });

  it("重なりが無ければ、固有名詞や公開の文は引かない", async () => {
    tx.asset.findMany.mockResolvedValue([row("架空トーク", "other", null, "message_body")]);
    expect(await findTalkCopies(user, "虹に気づいて手を叩いた", { assetIds: ["a"] })).toEqual([]);
    expect(tx.entity.findMany).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("手元のトークの抜粋 (本文の無い動画など) とも突き合わせる", async () => {
    const base = { kind: "video" as const, canonicalDate: null, sortAt: null, text: null };
    const talks = talkTextsOf([
      { ...base, id: "v", title: "架空トークの動画", source: { kind: "other", title: "Talk", url: null, publishedAt: null }, excerpts: [PHRASE] },
      { ...base, id: "w", title: "番組", source: { kind: "url", title: "番組", url: "https://example.com", publishedAt: null }, excerpts: ["別"] },
    ]);
    expect(talks).toEqual([{ label: "架空トークの動画", text: PHRASE }]);
    expect(await findTalkCopies(user, PHRASE, { assetIds: [], talks })).toHaveLength(1);
  });
});
