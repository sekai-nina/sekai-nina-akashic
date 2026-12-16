import { afterEach, describe, expect, it, vi } from "vitest";
import { ARCHIVE_MAX_REQUESTS, ARCHIVE_START, clampArchiveWindow, xSearchArchive, xSearchRecent } from "./x-search";

describe("clampArchiveWindow", () => {
  const now = Date.parse("2026-12-16T00:00:00Z");

  it("開始が空なら全期間の始まり、終了が空なら現在の少し前", () => {
    expect(clampArchiveWindow(null, null, now)).toEqual({
      start: ARCHIVE_START,
      end: "2026-12-15T23:59:45Z",
    });
  });

  it("7 日より前の期間もそのまま通す", () => {
    expect(clampArchiveWindow("2025-01-01T00:00:00Z", "2025-01-03T14:59:59Z", now)).toEqual({
      start: "2025-01-01T00:00:00Z",
      end: "2025-01-03T14:59:59Z",
    });
  });

  it("2006 年より前と未来は API が許す範囲に寄せる", () => {
    expect(clampArchiveWindow("2000-01-01T00:00:00Z", "2027-01-01T00:00:00Z", now)).toEqual({
      start: ARCHIVE_START,
      end: "2026-12-15T23:59:45Z",
    });
  });
});

function page(ids: string[], nextToken?: string) {
  return new Response(
    JSON.stringify({
      data: ids.map((id) => ({ id, text: `t${id}`, author_id: "u1", created_at: "2025-01-01T00:00:00.000Z" })),
      includes: { users: [{ id: "u1", username: "someone", name: "誰か" }] },
      meta: nextToken ? { next_token: nextToken } : {},
    }),
    { status: 200 }
  );
}

describe("xSearchArchive", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("search/all を 500 件ページで叩き、上限で打ち切ると truncated", async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => String(from + i));
    const fetchMock = vi.fn(async (url: string) => {
      urls.push(url);
      return urls.length === 1 ? page(ids(0, 500), "p2") : page(ids(500, 500), "p3");
    });
    vi.stubGlobal("fetch", fetchMock);

    const promise = xSearchArchive("#レポ", ARCHIVE_START, "2025-01-02T00:00:00Z", 1000, { bearerToken: "x" });
    await vi.runAllTimersAsync();
    const r = await promise;

    expect(r.tweets).toHaveLength(1000);
    expect(r.truncated).toBe(true);
    expect(urls).toHaveLength(2);
    const first = new URL(urls[0]);
    expect(first.pathname).toBe("/2/tweets/search/all");
    expect(first.searchParams.get("max_results")).toBe("500");
    expect(first.searchParams.get("start_time")).toBe(ARCHIVE_START);
    expect(new URL(urls[1]).searchParams.get("next_token")).toBe("p2");
  });

  it("続きが無ければ truncated にしない", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => page(["1", "2"])));
    const r = await xSearchArchive("#レポ", ARCHIVE_START, null, 1000, { bearerToken: "x" });
    expect(r.tweets.map((t) => t.tweetId)).toEqual(["1", "2"]);
    expect(r.truncated).toBe(false);
  });
});

describe("xSearchRecent", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("従来どおり search/recent を 100 件ページで叩く", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return page(["1"]);
      })
    );
    await xSearchRecent("q", null, null, 2, { bearerToken: "x", sinceId: "123" });
    const u = new URL(urls[0]);
    expect(u.pathname).toBe("/2/tweets/search/recent");
    expect(u.searchParams.get("max_results")).toBe("100");
    expect(u.searchParams.get("since_id")).toBe("123");
  });
});

describe("xSearchArchive のリクエスト上限", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("空のページが next_token 付きで続いても上限で止め、truncated にする", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => page([], "more"));
    vi.stubGlobal("fetch", fetchMock);
    const promise = xSearchArchive("#レポ", ARCHIVE_START, null, 1000, { bearerToken: "x" });
    await vi.runAllTimersAsync();
    const r = await promise;
    expect(fetchMock).toHaveBeenCalledTimes(ARCHIVE_MAX_REQUESTS);
    expect(r.tweets).toHaveLength(0);
    expect(r.truncated).toBe(true);
  });
});
