import { describe, expect, it, vi } from "vitest";
import type { GalleryItem } from "@/app/(main)/gallery/gallery-types";
import { cycleOrder, shuffle, SlideshowQueue, slideshowPlayable, SLIDESHOW_CHUNK } from "./slideshow";

function item(id: string, kind = "image", extra: Partial<GalleryItem> = {}): GalleryItem {
  return {
    id,
    assetId: id,
    title: id,
    kind,
    thumbnailUrl: kind === "audio" ? null : `https://r2.example/thumbnails/${id}.webp`,
    storageKey: null,
    storageProvider: null,
    playbackUrl: kind === "image" ? null : `https://r2.example/v/${id}.mp4`,
    clip: null,
    canonicalDate: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  };
}

/** 決まった乱数 (テストを毎回同じにする) */
function seeded(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function fetchersFor(ids: string[], make: (id: string) => GalleryItem | null = (id) => item(id)) {
  return {
    ids: vi.fn(async () => [...ids]),
    items: vi.fn(async (chunk: string[]) => chunk.map(make).filter((x): x is GalleryItem => x !== null)),
  };
}

async function take(q: SlideshowQueue, n: number): Promise<(string | null)[]> {
  const out: (string | null)[] = [];
  for (let i = 0; i < n; i++) out.push((await q.next())?.id ?? null);
  return out;
}

describe("shuffle / cycleOrder", () => {
  it("混ぜても中身は同じ", () => {
    const ids = Array.from({ length: 50 }, (_, i) => `a${i}`);
    expect(shuffle(ids, seeded()).sort()).toEqual([...ids].sort());
  });

  it("順番ならそのまま", () => {
    expect(cycleOrder(["a", "b", "c"], "sequential", "c")).toEqual(["a", "b", "c"]);
  });

  it("ランダムは前の周の最後を先頭にしない", () => {
    for (let seed = 1; seed < 200; seed++) {
      const order = cycleOrder(["a", "b", "c"], "random", "a", seeded(seed));
      expect(order[0]).not.toBe("a");
      expect([...order].sort()).toEqual(["a", "b", "c"]);
    }
  });
});

describe("slideshowPlayable", () => {
  it("画像はサムネイル、動画・音声は再生用コピーが要る", () => {
    expect(slideshowPlayable(item("i"))).toBe(true);
    expect(slideshowPlayable(item("i", "image", { thumbnailUrl: null }))).toBe(false);
    expect(slideshowPlayable(item("v", "video"))).toBe(true);
    expect(slideshowPlayable(item("v", "video", { playbackUrl: null }))).toBe(false);
    expect(slideshowPlayable(item("s", "audio"))).toBe(true);
    expect(slideshowPlayable(item("s", "audio", { playbackUrl: null }))).toBe(false);
  });
});

describe("SlideshowQueue", () => {
  it("順番: 最後まで行ったら最初へ戻る (周の変わり目で id を読み直す)", async () => {
    const f = fetchersFor(["a", "b", "c"]);
    const q = new SlideshowQueue(f, "sequential");
    expect(await take(q, 7)).toEqual(["a", "b", "c", "a", "b", "c", "a"]);
    expect(f.ids).toHaveBeenCalledTimes(3);
  });

  it("ランダム: 全件を回ってから混ぜ直す", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `a${i}`);
    const q = new SlideshowQueue(fetchersFor(ids), "random", seeded(7));
    const first = await take(q, 20);
    const second = await take(q, 20);
    expect([...first].sort()).toEqual([...ids].sort());
    expect([...second].sort()).toEqual([...ids].sort());
    expect(second).not.toEqual(first);
    expect(second[0]).not.toBe(first[19]);
  });

  it("中身は数件ずつしか読まない", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => `a${i}`);
    const f = fetchersFor(ids);
    const q = new SlideshowQueue(f, "sequential");
    await take(q, 3);
    expect(f.items).toHaveBeenCalledTimes(1);
    expect(f.items.mock.calls[0][0]).toHaveLength(SLIDESHOW_CHUNK);
  });

  it("流せないもの (再生用コピーの無い動画) は飛ばす", async () => {
    const f = fetchersFor(["a", "v", "b"], (id) => (id === "v" ? item(id, "video", { playbackUrl: null }) : item(id)));
    const q = new SlideshowQueue(f, "sequential");
    expect(await take(q, 4)).toEqual(["a", "b", "a", "b"]);
  });

  it("1 件も流せなければ止まる (無限に読み直さない)", async () => {
    const f = fetchersFor(["v"], (id) => item(id, "video", { playbackUrl: null }));
    const q = new SlideshowQueue(f, "sequential");
    expect(await q.next()).toBeNull();
    expect(f.ids).toHaveBeenCalledTimes(1);
  });

  it("空なら null", async () => {
    const q = new SlideshowQueue(fetchersFor([]), "random");
    expect(await q.next()).toBeNull();
  });

  it("同時に呼ばれても同じものを 2 度読まない", async () => {
    const f = fetchersFor(["a", "b", "c"]);
    const q = new SlideshowQueue(f, "sequential");
    const [x, y] = await Promise.all([q.next(), q.next()]);
    expect([x?.id, y?.id].sort()).toEqual(["a", "b"]);
    expect(f.items).toHaveBeenCalledTimes(1);
  });
});

describe("SlideshowQueue.pushFront", () => {
  it("戻したものが次に出る", async () => {
    const q = new SlideshowQueue(fetchersFor(["a", "b", "c"]), "sequential");
    const a = await q.next();
    q.pushFront(a!);
    expect(await take(q, 3)).toEqual(["a", "b", "c"]);
  });
});
