/**
 * 場面の discover (`nextDiscoverAsset`) は RLS をバイパスして区分を明示で絞る。
 * 選ぶ動画と順番が、RLS 越しに `Asset` を新しい順に探すのと同じことを、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";
import { NINA_ENTITY_ID as NINA } from "@/lib/nina";
import { SCENE_VERSION } from "@/lib/video-scenes/policy";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const LEVELS = ["public", "internal", "confidential", "restricted"] as const;

describe.skipIf(!ADMIN_URL)("場面の discover (ローカル DB)", () => {
  let f: FitanDb;
  let scenes: typeof import("./video-scenes");
  let withClearance: typeof import("@/lib/db").withClearance;

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_scene_discover");
    scenes = await import("./video-scenes");
    ({ withClearance } = await import("@/lib/db"));
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  async function seed() {
    await f.reset();
    await f.db.entity.createMany({ data: [NINA, "other"].map((id) => ({ id, type: "person" as const, canonicalName: id, normalizedName: id })) });
    const assets: Prisma.AssetCreateManyInput[] = [];
    const links: Prisma.AssetEntityCreateManyInput[] = [];
    const faces: Prisma.FaceDetectionCreateManyInput[] = [];
    const tasks: Prisma.VideoSceneTaskCreateManyInput[] = [];
    const t0 = Date.UTC(2026, 0, 1);
    // 条件の組み合わせを、周期をずらして全部作る。createdAt は 3 件ずつ同じ時刻にして、id の並びも比べる
    for (let i = 0; i < 240; i++) {
      const id = `v${String((i * 77) % 240).padStart(4, "0")}`;
      assets.push({
        id, title: id, classification: LEVELS[i % 4],
        kind: i % 11 === 0 ? "image" : "video",
        storageProvider: i % 13 === 0 ? "local_none" : "gdrive",
        storageKey: i % 17 === 0 ? null : `k${i}`,
        createdAt: new Date(t0 + Math.floor(i / 3) * 60_000),
      });
      if (i % 3 === 0) links.push({ assetId: id, entityId: NINA });
      if (i % 5 === 0) links.push({ assetId: id, entityId: "other" });
      // 本人のタグが無く、ほかの人で確定した顔だけの動画も混ざる (選んではいけない)
      if (i % 7 === 0 || i % 9 === 0) {
        const confirmed = i % 2 === 0;
        faces.push({
          assetId: id, modelVersion: "m@1", x1: 0, y1: 0, x2: 1, y2: 1, detScore: 0.9, embedding: Buffer.from([1]),
          status: confirmed ? "confirmed" : "auto", predictedEntityId: NINA, confirmedEntityId: confirmed ? (i % 8 < 4 ? NINA : "other") : null,
        });
      }
      // 分析済み・古い版で分析済み・書き出しだけ
      const key = [`${SCENE_VERSION}:analyze:`, "scenes-v0:analyze:", `${SCENE_VERSION}:export:`][Math.floor(i / 4) % 8];
      if (key) tasks.push({ assetId: id, requestKey: `${key}${id}`, kind: key.includes("export") ? "export" : "analyze", requestedById: OWNER.id });
    }
    await f.db.asset.createMany({ data: assets });
    await f.db.assetEntity.createMany({ data: links });
    await f.db.faceDetection.createMany({ data: faces });
    await f.db.videoSceneTask.createMany({ data: tasks });
  }

  /** RLS 越しに、条件をそのまま書いて新しい順に全部 */
  const expected = (clearance: string) =>
    withClearance(clearance, (tx) =>
      tx.asset.findMany({
        where: {
          kind: "video", storageProvider: "gdrive", storageKey: { not: null },
          OR: [{ entities: { some: { entityId: NINA } } }, { faceDetections: { some: { confirmedEntityId: NINA } } }],
          videoSceneTasks: { none: { requestKey: { startsWith: `${SCENE_VERSION}:analyze:` } } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      })
    );

  for (const clearance of LEVELS) {
    it(`選ぶ動画と順番が RLS 越しと同じ: ${clearance}`, async () => {
      await seed();
      const want = (await expected(clearance)).map((a) => a.id);
      expect(want.length).toBeGreaterThan(5);
      const got: string[] = [];
      for (;;) {
        const next = await scenes.nextDiscoverAsset(clearance);
        if (!next) break;
        got.push(next.id);
        if (got.length > want.length) break;
        await f.db.videoSceneTask.create({ data: { assetId: next.id, requestKey: `${SCENE_VERSION}:analyze:${next.id}`, kind: "analyze", requestedById: OWNER.id } });
      }
      expect(got).toEqual(want);
    }, 60_000);
  }
});
