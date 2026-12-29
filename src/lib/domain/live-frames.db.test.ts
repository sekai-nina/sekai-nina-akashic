/**
 * ライブ映像の衣装のコマを、本番と同じ RLS をかけた実 DB で確かめる (R2 と画像の生成だけ偽物。画像は作り物)。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

const VIEWER = { id: "viewer", role: "viewer", clearance: "restricted" };
const sent = vi.hoisted(() => [] as { photos: { id: string }[]; extraPrompt: string }[]);
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/r2/videos", async (original) => ({
  ...(await original<object>()),
  signPlaybackUrl: async (key: string) => `https://signed.example.com/${key}`,
  readPlaybackImage: async (key: string) =>
    key.includes("kieta") ? null : sharp({ create: { width: 300, height: 450, channels: 3, background: "#4060a0" } }).webp().toBuffer(),
}));
vi.mock("@/lib/meetgreet/sketch", async (original) => ({
  ...(await original<object>()),
  generateSketches: async (input: (typeof sent)[number]) => (sent.push(input), [{ key: "live/live/sketch/1-0.png", url: "u" }]),
}));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;

describe.skipIf(!ADMIN_URL)("ライブ映像の衣装のコマ (ローカル DB)", () => {
  let f: FitanDb;
  let frames: typeof import("./live-frames");
  let sketch: typeof import("./live-sketch");
  let lives: typeof import("./lives");
  let lib: typeof import("@/lib/db");

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_live_frames");
    [frames, sketch, lives, lib] = await Promise.all([import("./live-frames"), import("./live-sketch"), import("./lives"), import("@/lib/db")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  beforeEach(async () => {
    await f.reset();
    sent.length = 0;
    for (const [id, classification] of [["live", "internal"], ["himitsu", "confidential"]] as const) {
      await f.db.dossier.create({ data: { id: `d-${id}`, title: id, ownerId: OWNER.id, classification: "internal", viewMode: "clearance", editMode: "clearance" } });
      await f.db.live.create({ data: { id, name: `見本 ${id}`, classification, dossierId: `d-${id}`, createdById: OWNER.id, performances: { create: { date: "2026-11-03", sortOrder: 0 } } } });
      await f.db.liveFrame.createMany({
        data: Array.from({ length: 17 }, (_, i) => ({
          id: `${id}-${i}`, liveId: id, date: "2026-11-03", atMs: i * 1000, song: `曲${i}`, outfit: i < 2 ? 1 : i < 4 ? 2 : 3, sortOrder: i, unsure: i === 16,
          rect: { x: 0, y: 0, w: 0.5, h: 1 }, cropKey: `live-frames/${id}/${i}-crop.webp`, fullKey: `live-frames/${id}/${i}-full.webp`,
        })),
      });
    }
  });

  const row = (id: string) => f.db.liveFrame.findUniqueOrThrow({ where: { id } });
  const owner = (id: string) => f.db.live.findUniqueOrThrow({ where: { id } });

  it("RLS: 親のライブの機密に従い、クリアランスが無ければ 0 行。上の機密のライブには足せない", async () => {
    const count = (c: string) => lib.withClearance(c, (tx) => tx.liveFrame.count());
    expect([await lib.prisma.liveFrame.count(), await count("public"), await count("internal"), await count("confidential")]).toEqual([0, 0, 17, 34]);
    const add = lib.withClearance("internal", (tx) =>
      tx.liveFrame.create({ data: { liveId: "himitsu", date: "2026-11-03", atMs: 99_000, outfit: 1, rect: {}, cropKey: "a", fullKey: "b" } }));
    await expect(add).rejects.toThrow(/row-level security/);
  });

  it("見えるのは admin / member だけ。viewer にはあることも出ない", async () => {
    expect(await frames.listLiveFrames(VIEWER as never, "live")).toEqual([]);
    expect(await frames.listFrameRefs(VIEWER as never, "live")).toEqual({ registered: false, total: 0, outfits: 0, refs: [], byOutfit: {}, loose: false });
    expect(await frames.listLiveFrames(MEMBER as never, "himitsu")).toEqual([]);
    const list = await frames.listLiveFrames(MEMBER as never, "live");
    expect([list.length, list[0].thumbUrl]).toEqual([17, "https://signed.example.com/live-frames/live/0-thumb.webp"]);
    expect(JSON.stringify(list[0])).not.toContain("cropKey");
  });

  it("参照に入れると置き換わり、15 枚まで。1 枚外しても候補に残る", async () => {
    await frames.setFrameRefs(MEMBER as never, "live", ["live-0", "live-2"]);
    await frames.setFrameRefs(MEMBER as never, "live", ["live-2", "live-5"]);
    expect((await frames.listFrameRefs(MEMBER as never, "live")).refs.map((r) => r.id)).toEqual(["live-2", "live-5"]);
    await frames.removeFrameRef(MEMBER as never, "live", "live-2");
    expect(await frames.listFrameRefs(MEMBER as never, "live")).toMatchObject({ total: 16, outfits: 3, refs: [{ id: "live-5", title: "衣装 3 11/3 0:05 曲5" }] });
    await expect(frames.setFrameRefs(MEMBER as never, "live", Array.from({ length: 16 }, (_, i) => `live-${i}`))).rejects.toThrow("15 枚まで");
    await expect(frames.setFrameRefs(MEMBER as never, "live", ["himitsu-0"])).rejects.toThrow("見つかりません");
    expect((await frames.listFrameRefs(MEMBER as never, "live")).refs).toHaveLength(1);
  });

  it("違う人にすると参照からも外れ、戻せる。行は消えない", async () => {
    await frames.setFrameRefs(MEMBER as never, "live", ["live-0"]);
    await frames.setFrameRejected(MEMBER as never, "live", "live-0", true);
    expect(await row("live-0")).toMatchObject({ rejected: true, isRef: false });
    await expect(frames.setFrameRefs(MEMBER as never, "live", ["live-0"])).rejects.toThrow("見つかりません");
    await frames.setFrameRejected(MEMBER as never, "live", "live-0", false);
    expect(await row("live-0")).toMatchObject({ rejected: false });
    expect(await f.db.liveFrame.count({ where: { liveId: "live" } })).toBe(17);
  });

  it("まとめる・分けるが DB に入り、ほかのライブは変わらない", async () => {
    const outfits = async (id: string) => (await f.db.liveFrame.findMany({ where: { liveId: id }, orderBy: { atMs: "asc" }, take: 5 })).map((r) => r.outfit);
    await frames.mergeOutfit(MEMBER as never, "live", 2);
    expect(await outfits("live")).toEqual([1, 1, 1, 1, 2]);
    await frames.splitOutfit(MEMBER as never, "live", "live-1");
    expect(await outfits("live")).toEqual([1, 2, 2, 2, 3]);
    await expect(frames.mergeOutfit(MEMBER as never, "live", 1)).rejects.toThrow("まとめる相手");
    expect(await outfits("himitsu")).toEqual([1, 1, 2, 2, 3]);
  });

  it("企画に写真が 0 枚でも、参照のコマだけで作れる。コマのときだけ、字幕と隣の人を描かない一言が足される", async () => {
    await frames.setFrameRefs(MEMBER as never, "live", ["live-0", "live-2"]);
    const { usedPhotos } = await sketch.generateSketch(MEMBER as never, await owner("live"), { assetIds: [], frameIds: ["live-0", "live-2"] });
    expect([usedPhotos, sent[0].photos.length]).toEqual([2, 2]);
    expect(sent[0].extraPrompt).toMatch(/字幕・曲名・ロゴ/);
    expect((await owner("live")).sketchCandidates).toEqual(["live/live/sketch/1-0.png"]);
  });

  it("参照に入れていないコマ・ほかのライブのコマ・機密の高いライブでは作らない", async () => {
    await frames.setFrameRefs(OWNER as never, "himitsu", ["himitsu-0"]);
    const make = async (id: string, frameIds: string[]) => sketch.generateSketch(OWNER as never, await owner(id), { assetIds: [], frameIds });
    await expect(make("live", ["live-0"])).rejects.toThrow("コマが見つかりません");
    await expect(make("live", ["himitsu-0"])).rejects.toThrow("コマが見つかりません");
    await expect(make("himitsu", ["himitsu-0"])).rejects.toThrow("機密レベルが高い");
    expect(sent).toEqual([]);
  });

  it("コマにも切り抜きの枠を付けられる", async () => {
    await frames.setFrameRefs(MEMBER as never, "live", ["live-0"]);
    const rect = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
    await sketch.saveSketchCrops(MEMBER as never, await owner("live"), { "live-0": rect });
    expect((await owner("live")).sketchCrops).toEqual({ "live-0": rect });
  });

  it("外に出ない: 素材・企画・関連メディアは増えず、API の形・記事の下書きに置き場所も URL も出ない", async () => {
    await frames.setFrameRefs(MEMBER as never, "live", ["live-0", "live-2"]);
    await sketch.generateSketch(MEMBER as never, await owner("live"), { assetIds: [], frameIds: ["live-0"] });
    expect(await Promise.all([f.db.asset.count(), f.db.dossierItem.count(), f.db.articleSource.count(), f.db.article.count()])).toEqual([0, 0, 0, 0]);
    expect(await sketch.listSketchSources(MEMBER as never, { dossierId: "d-live" })).toEqual([]);

    const { projectLive } = await import("@/lib/live/api");
    const detail = await lives.getLive(MEMBER as never, "live");
    const { previewArticle } = await import("./article-generate");
    const preview = await previewArticle(MEMBER as never, { kind: "live", live: detail } as never).catch((e: Error) => ({ error: e.message }));
    for (const out of [projectLive(detail!), detail, preview]) {
      const text = JSON.stringify(out);
      expect(text.length).toBeGreaterThan(10);
      expect(text).not.toMatch(/live-frames|signed\.example|cropKey|"frames"/);
    }
  });
});
