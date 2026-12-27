/** /coverage の件数の列: 期限切れ・同時に開いたとき・失敗したときのふるまい (2026-12-27) */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  store: new Map<string, { at: number; value: unknown }>(),
  count: vi.fn(),
  open: 0,
  maxOpen: 0,
}));

// 本物の unstable_cache と同じく、期限切れなら古い値を返して裏で作り直し、失敗したら古い値を残す
vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => Promise<unknown>, key: string[], { revalidate }: { revalidate: number }) => async () => {
    const k = key.join();
    const save = async () => {
      const value = await fn();
      m.store.set(k, { at: Date.now(), value });
      return value;
    };
    const hit = m.store.get(k);
    if (!hit) return save();
    if (Date.now() - hit.at > revalidate * 1000) void save().catch(() => {});
    return hit.value;
  },
}));
vi.mock("@/lib/db", () => ({
  withClearance: vi.fn(),
  prismaInternal: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      m.maxOpen = Math.max(m.maxOpen, ++m.open);
      try {
        return await fn({ $executeRaw: async () => 0, $queryRaw: async () => [{ count: await m.count(), latest: "2026-11-01" }] });
      } finally {
        m.open--;
      }
    },
  },
}));

import { getSourceItemStats } from "./coverage";

const source = (key: string) => ({ id: key, key, itemRule: "source_url" as const, publisherPattern: `${key}%`, titlePattern: null, active: true });
const SOURCES = ["a", "b", "c"].map(source);
const read = async (clearance = "restricted") => {
  const view = await getSourceItemStats(SOURCES, clearance);
  return { previous: view.previous?.a.count ?? null, latest: (await view.latest)?.a.count ?? null };
};

describe("getSourceItemStats", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-11-02T00:00:00Z") });
    m.store.clear();
    m.count.mockReset().mockImplementation(async () => 1);
    m.maxOpen = 0;
  });
  const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

  it("期限切れなら、前の値をすぐ返し、数え直した値も渡す", async () => {
    await read();
    later(5);
    m.count.mockImplementation(async () => 2);
    expect(await read()).toEqual({ previous: 1, latest: 2 });
    expect(await read()).toEqual({ previous: 2, latest: 2 });
  });

  it("同時に開いても数え直しは 1 回。権限が違うものも同時には走らない", async () => {
    await Promise.all([read(), read(), read(), read("internal"), read("public")]);
    expect(m.count).toHaveBeenCalledTimes(3 * SOURCES.length);
    expect(m.maxOpen).toBe(1);
  });

  it("数え直しに失敗したら、1 時間までは前の値、過ぎたら出さない。次に開くとまた数え直す", async () => {
    await read();
    m.count.mockRejectedValue(new Error("timeout"));
    later(5);
    expect(await read()).toEqual({ previous: 1, latest: 1 });
    later(60);
    expect(await read()).toEqual({ previous: 1, latest: null });
    m.count.mockReset().mockImplementation(async () => 3);
    expect(await read()).toEqual({ previous: 1, latest: 3 });
  });

  it("前の値が無くて失敗しても投げない", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.count.mockRejectedValue(new Error("timeout"));
    expect(await read()).toEqual({ previous: null, latest: null });
  });
});
