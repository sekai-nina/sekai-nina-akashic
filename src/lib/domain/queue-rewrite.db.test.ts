/**
 * 待ち行列の問い合わせの書き換え (2026-12-17) で、拾う行が変わっていないことを実 DB で確かめる。
 *
 * - 顔認識の queue (`selectFaceQueue` / `countFaceQueue`) … 書き換え前の 1 本の WHERE と同じ行・同じ順
 * - 文字起こしの cron (`pendingTranscribeTargets`) … `autoTranscribeWhere` を `Asset` にそのまま当てた結果と同じ
 * - 場面の discover (`nextDiscoverAsset`) … 書き換え前の findFirst と同じ 1 件
 * - 顔の確認の一覧 (`listReviewFaces`、2026-12-19) … 書き換え前の findMany (RLS の代わりに classification で絞る) と同じ顔・同じ順
 *
 * 行を書き込むので、**使い捨てのローカル Postgres でしか動かさない。** `QUEUE_TEST_DATABASE_URL` が無ければ skip
 * (CI もこの状態)。localhost 以外を指していたら落とす (`.env` の DATABASE_URL は本番なので取り違えない)。
 *
 * ```bash
 * docker run -d --rm --name akashic-queue-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=akashic_test -p 55439:5432 postgres:17-alpine
 * pnpm exec prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script \
 *   | docker exec -i akashic-queue-test psql -q -v ON_ERROR_STOP=1 -U postgres -d akashic_test
 * QUEUE_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55439/akashic_test pnpm test queue-rewrite
 * ```
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { NINA_ENTITY_ID as NINA } from "@/lib/nina";

const URL_ENV = process.env.QUEUE_TEST_DATABASE_URL;
const PREFIX = "qrt";

function assertLocal(url: string) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`QUEUE_TEST_DATABASE_URL はローカルの使い捨て DB だけ: ${host}`);
}

/** 決まった種から作る乱数 (同じデータで何度でも流せるように) */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe.skipIf(!URL_ENV)("待ち行列の書き換えで拾う行が変わらない (ローカル DB)", () => {
  let db: PrismaClient;
  let faces: typeof import("./faces");
  let transcribe: typeof import("./transcribe");
  let scenes: typeof import("./video-scenes");
  let classification: typeof import("@/lib/classification");
  let review: typeof import("./face-review");

  beforeAll(async () => {
    assertLocal(URL_ENV!);
    process.env.DATABASE_URL = URL_ENV;
    process.env.DIRECT_URL = URL_ENV;
    ({ prismaInternal: db } = await import("@/lib/db"));
    faces = await import("./faces");
    transcribe = await import("./transcribe");
    scenes = await import("./video-scenes");
    classification = await import("@/lib/classification");
    review = await import("./face-review");
    await cleanup();
    await seed();
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await cleanup();
    await db.$disconnect();
  });

  async function cleanup() {
    // 自分が入れた行 (id の接頭辞) だけを消す。子の行は Asset の onDelete: Cascade で消える
    await db.asset.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await db.tiktokWatchTarget.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await db.user.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await db.entity.deleteMany({ where: { id: { in: [NINA, `${PREFIX}-talk`, `${PREFIX}-other`] } } });
  }

  async function seed() {
    const r = rng(20261217);
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    await db.entity.createMany({ data: [
      { id: NINA, type: "person", canonicalName: `${PREFIX}-坂井新奈` },
      { id: `${PREFIX}-talk`, type: "tag", canonicalName: "トーク" },
      { id: `${PREFIX}-other`, type: "person", canonicalName: `${PREFIX}-ほか` },
    ] });
    await db.user.create({ data: { id: `${PREFIX}-user`, email: `${PREFIX}@example.invalid`, name: "t", passwordHash: "x" } });
    await db.tiktokWatchTarget.create({ data: { id: `${PREFIX}-tt`, handle: `${PREFIX}-handle` } });

    const assets: Prisma.AssetCreateManyInput[] = [];
    const links: Prisma.AssetEntityCreateManyInput[] = [];
    const scans: Prisma.FaceScanCreateManyInput[] = [];
    const detections: Prisma.FaceDetectionCreateManyInput[] = [];
    const tiktoks: Prisma.TiktokVideoCreateManyInput[] = [];
    const tasks: Prisma.VideoSceneTaskCreateManyInput[] = [];
    const texts: Prisma.AssetTextCreateManyInput[] = [];
    const t0 = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 1500; i++) {
      const id = `${PREFIX}${String(i).padStart(5, "0")}`;
      const kind = pick(["image", "image", "image", "video", "video", "audio", "text"] as const);
      assets.push({
        id, kind,
        title: r() < 0.1 ? `acct video 2026-07-22T11:18` : `asset ${i}`,
        storageProvider: r() < 0.85 ? "gdrive" : "local_none",
        storageKey: r() < 0.9 ? `drive-${i}` : null,
        classification: pick(["public", "internal", "internal", "internal", "confidential", "restricted"] as const),
        fileSize: r() < 0.1 ? null : Math.floor(r() * 400_000_000),
        // 同じ時刻を混ぜて、createdAt が並んだときの順 (id の降順) も比べる
        createdAt: new Date(t0 + Math.floor(r() * 1000) * 60_000),
        transcribedAt: r() < 0.3 ? new Date(t0) : null,
      });
      if (r() < 0.35) links.push({ assetId: id, entityId: NINA });
      if (r() < 0.4) links.push({ assetId: id, entityId: `${PREFIX}-talk` });
      if (r() < 0.2) links.push({ assetId: id, entityId: `${PREFIX}-other` });
      for (const mv of ["m@1", "m@1:video", "old@0"]) if (r() < 0.5) scans.push({ assetId: id, modelVersion: mv, faceCount: 0 });
      if (r() < 0.15) {
        const confirmed = r() < 0.6;
        detections.push({
          assetId: id, modelVersion: "m@1", x1: 0, y1: 0, x2: 1, y2: 1, detScore: 0.9, embedding: Buffer.from([1]),
          status: confirmed ? "confirmed" : "auto", confirmedEntityId: confirmed ? pick([NINA, `${PREFIX}-other`]) : null,
        });
      }
      if (r() < 0.08) tiktoks.push({ targetId: `${PREFIX}-tt`, videoId: `${PREFIX}-v${i}`, createTime: new Date(t0), assetId: id });
      if (r() < 0.5) {
        const key = pick(["scenes-v1:analyze:", "scenes-v0:analyze:", "scenes-v1:export:"]);
        tasks.push({ assetId: id, requestKey: `${key}${id}`, kind: key.includes("export") ? "export" : "analyze", requestedById: `${PREFIX}-user` });
      }
      if (r() < 0.1) texts.push({ assetId: id, textType: "transcript", content: "x" });
    }
    await db.asset.createMany({ data: assets });
    await db.assetEntity.createMany({ data: links });
    await db.faceScan.createMany({ data: scans });
    await db.faceDetection.createMany({ data: detections });
    await db.tiktokVideo.createMany({ data: tiktoks });
    await db.videoSceneTask.createMany({ data: tasks });
    await db.assetText.createMany({ data: texts });

    // 顔の確認の一覧用 (上の乱数の並びを変えないよう、別の種で後から足す)
    const r2 = rng(20261219);
    const reviewFaces: Prisma.FaceDetectionCreateManyInput[] = [];
    for (let i = 0; i < 1500; i++) {
      const n = Math.floor(r2() * 4);
      for (let k = 0; k < n; k++) {
        reviewFaces.push({
          assetId: `${PREFIX}${String(i).padStart(5, "0")}`, modelVersion: "m@1", x1: k, y1: 0, x2: k + 1, y2: 1, detScore: 0.9, embedding: Buffer.from([1]),
          status: r2() < 0.6 ? "pending" : "auto",
          predictedEntityId: r2() < 0.1 ? null : r2() < 0.6 ? NINA : `${PREFIX}-other`,
          // 同じ似ている度合い・null を混ぜて、2 つ目の並び (id) も比べる
          similarity: r2() < 0.05 ? null : Math.round(r2() * 20) / 20,
          frameSec: r2() < 0.2 ? 1.5 : null,
        });
      }
    }
    await db.faceDetection.createMany({ data: reviewFaces });
  }

  /** 書き換え前の顔認識の queue (src/lib/domain/faces.ts の旧 queueWhere + fetchQueueCandidates) */
  function oldFaceWhere(clearance: string, mv: string, vmv: string) {
    return Prisma.sql`
      a."storageProvider" = 'gdrive' AND a."storageKey" IS NOT NULL
      AND ${classification.classificationFilterSql(clearance)}
      AND (
        a.kind = 'image'
        OR (
          a.kind = 'video' AND a."fileSize" <= ${faces.FACE_VIDEO_MAX_BYTES}
          AND (
            EXISTS (
              SELECT 1 FROM "AssetEntity" ae JOIN "Entity" e ON e.id = ae."entityId"
              WHERE ae."assetId" = a.id AND e.type = 'tag' AND e."canonicalName" = ${faces.FACE_VIDEO_TAG}
            )
            OR EXISTS (SELECT 1 FROM "TiktokVideo" t WHERE t."assetId" = a.id)
            OR strpos(a.title, ${faces.FACE_INSTA_VIDEO_TITLE}) > 0
          )
        )
      )
      AND NOT EXISTS (SELECT 1 FROM "FaceScan" s WHERE s."assetId" = a.id AND s."modelVersion" = CASE WHEN a.kind = 'video' THEN ${vmv} ELSE ${mv} END)`;
  }

  const onlyOurs = (rows: { id: string }[]) => rows.map((r) => r.id).filter((id) => id.startsWith(PREFIX));

  for (const [clearance, mv, vmv] of [
    ["internal", "m@1", "m@1:video"],
    ["restricted", "m@1", "m@1:video"],
    ["public", "old@0", "old@0"],
    ["internal", "new@9", "new@9:video"], // まだ何も処理していないモデル (未処理が多い)
  ] as const) {
    it(`顔認識の queue: ${clearance} / ${mv} / ${vmv}`, async () => {
      const take = 2000; // 全件を比べる
      const old = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT a.id FROM "Asset" a WHERE ${oldFaceWhere(clearance, mv, vmv)} ORDER BY a."createdAt" DESC, a.id DESC LIMIT ${take}`);
      const now = await faces.selectFaceQueue(clearance, mv, vmv, take);
      // 旧版も新版も ORDER BY は createdAt だけ (同じ時刻の並びは決まらない) なので、時刻の並びと集合で比べる
      expect(new Set(onlyOurs(now))).toEqual(new Set(onlyOurs(old)));
      const times = now.map((r) => r.createdAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
      expect(onlyOurs(old).length).toBeGreaterThan(0);

      const [{ n: oldCount }] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
        SELECT count(*)::int AS n FROM "Asset" a WHERE ${oldFaceWhere(clearance, mv, vmv)}`);
      expect(await faces.countFaceQueue(clearance, mv, vmv)).toBe(oldCount);
    });
  }

  it("顔認識の queue: 先頭 n 件は新しい順の先頭と同じ", async () => {
    const all = await faces.selectFaceQueue("internal", "new@9", "new@9:video", 5000);
    const top = await faces.selectFaceQueue("internal", "new@9", "new@9:video", 37);
    expect(top.map((r) => r.createdAt.getTime())).toEqual(all.slice(0, 37).map((r) => r.createdAt.getTime()));
  });

  for (const [clearance, mode, entity] of [
    ["internal", "pending", NINA],
    ["internal", "auto", NINA],
    ["restricted", "pending", null],
    ["public", "auto", null],
  ] as const) {
    it(`顔の確認の一覧: ${clearance} / ${mode} / ${entity ? "坂井新奈" : "全員"}`, async () => {
      const dir = mode === "pending" ? "desc" : "asc";
      const old = await db.faceDetection.findMany({
        where: {
          status: mode, frameSec: null,
          asset: { kind: "image", id: { startsWith: PREFIX }, classification: { in: classification.accessibleClassifications(clearance) } },
          ...(entity ? { predictedEntityId: entity } : { predictedEntityId: { not: null } }),
        },
        orderBy: [{ similarity: dir }, { id: dir }],
        select: { id: true },
      });
      expect(old.length).toBeGreaterThan(review.REVIEW_PAGE_SIZE); // 2 ページ以上にまたがる
      const now: string[] = [];
      for (let page = 1; ; page++) {
        const rows = await review.listReviewFaces(clearance, mode, entity, page);
        now.push(...rows.map((r) => r.id));
        if (rows.length < review.REVIEW_PAGE_SIZE) break;
      }
      // 他のテストの顔 (接頭辞の無い資産) は seed に無いので、全件がこのテストの顔
      expect(now).toEqual(old.map((f) => f.id));
    });
  }

  it("文字起こしの cron: autoTranscribeWhere をそのまま当てた結果と同じ", async () => {
    const old = await db.asset.findMany({ where: transcribe.autoTranscribeWhere(), orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true } });
    const { rows: now } = await transcribe.pendingTranscribeTargets();
    expect(onlyOurs(old).length).toBeGreaterThan(0);
    expect(new Set(onlyOurs(now))).toEqual(new Set(onlyOurs(old)));
    expect(now.map((r) => r.createdAt.getTime())).toEqual(old.map((r) => r.createdAt.getTime()));
  });

  // ローカル DB には RLS のポリシーが無いので、どちらもクリアランスで絞られない状態で比べる
  // (本番と同じ RLS をかけたときに同じ動画を選ぶことは scene-discover.db.test.ts で見る)
  const oldDiscover = () => db.asset.findFirst({ where: {
    kind: "video", storageProvider: "gdrive", storageKey: { not: null },
    OR: [{ entities: { some: { entityId: NINA } } }, { faceDetections: { some: { confirmedEntityId: NINA } } }],
    videoSceneTasks: { none: { requestKey: { startsWith: "scenes-v1:analyze:" } } },
  }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });

  it("場面の discover: 書き換え前の findFirst と同じ 1 件 (同じ時刻の並びも含む)", async () => {
    // 1 件ずつ分析済みにしながら、毎回同じ動画を選ぶことを確かめる
    let rounds = 0;
    for (;;) {
      const old = await oldDiscover();
      const now = await scenes.nextDiscoverAsset("restricted");
      expect(now?.id ?? null).toBe(old?.id ?? null);
      if (!old) break;
      await db.videoSceneTask.create({ data: { assetId: old.id, requestKey: `scenes-v1:analyze:${old.id}`, kind: "analyze", requestedById: `${PREFIX}-user` } });
      rounds++;
    }
    // 候補を使い切った (= 本番のふだんの状態) ときは null
    expect(rounds).toBeGreaterThan(5);
  });
});
