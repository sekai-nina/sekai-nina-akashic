/**
 * 進捗の問い合わせの書き換え (2026-12-27) で、出るものが変わっていないことを、本番と同じ RLS をかけた実 DB で確かめる。
 *
 * - トークのある日の一覧 (`deriveItems`)・日ごとのクリップの数 (`listMaterialClipProgress`) … 全件を JOIN する書き方と同じ
 * - 本人ブログの一覧 (`listBlogQuoteProgress`) … RLS 越しに条件を全部当てる書き方と同じ
 *
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/drive", () => ({ backupAssetToDrive: async () => {}, backupTextToDrive: async () => {}, isDriveEnabled: () => false }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const LEVELS = ["public", "internal", "confidential", "restricted"] as const;
const PUBLISHERS = ["Talk (Sony Music)", "Talk (Sony Music) 見本", "日向坂46公式ブログ", "Lemino", null];
const URLS = ["https://www.hinatazaka46.com/s/official/diary/detail/", "http://example.com/diary/detail/", "https://example.com/news/"];

/** 決まった種から作る乱数 (同じデータで何度でも流せるように) */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

describe.skipIf(!ADMIN_URL)("進捗の書き換えで出るものが変わらない (ローカル DB)", () => {
  let f: FitanDb;
  let lib: typeof import("@/lib/db");
  let clips: typeof import("./material-clip-progress");
  let blogs: typeof import("./blog-quotes");
  const days = new Map<string, string[]>();

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_progress_rewrite");
    await f.reset();
    lib = await import("@/lib/db");
    clips = await import("./material-clip-progress");
    blogs = await import("./blog-quotes");
    const { db } = f;
    const r = rng(20261227);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    await db.dataSource.createMany({ data: [{ id: "ds", key: "talk", name: "トーク", kind: "talk", itemRule: "talk_date", publisherPattern: "Talk (Sony Music)%", classification: "public" }] });
    await db.entity.createMany({ data: [["nina", "person", "坂井新奈"], ["other", "person", "別の人"], ["tag", "tag", "坂井新奈"]].map(([id, type, name]) => ({ id, type: type as never, canonicalName: name, normalizedName: name })) });
    // 90 日に 1,200 件。日本時間の 0 時の前後・日付なし・トークの無い日を混ぜる
    const start = Date.parse("2026-08-01T15:00:00Z");
    const assets = Array.from({ length: 1_200 }, (_, i) => {
      const day = Math.floor(r() * 90);
      const offset = pick([0, 0, 86_399_999, Math.floor(r() * 86_400_000)]);
      const canonicalDate = r() < 0.05 ? null : new Date(start + day * 86_400_000 + offset);
      return { id: `a${i}`, kind: pick(["text", "text", "image", "video"] as const), title: `見本 ${i}`, classification: pick(LEVELS), canonicalDate, gap: day % 7 === 0 };
    });
    await db.asset.createMany({ data: assets.map(({ gap: _gap, ...a }) => a) });
    await db.sourceRecord.createMany({
      data: assets.flatMap((a, i) => Array.from({ length: pick([0, 1, 1, 1, 2]) }, () => ({ assetId: a.id, sourceKind: "url" as const, publisher: a.gap ? "Lemino" : pick(PUBLISHERS), url: r() < 0.2 ? null : `${pick(URLS)}${i}` }))),
    });
    await db.assetEntity.createMany({ data: assets.flatMap((a) => (r() < 0.6 ? [{ assetId: a.id, entityId: pick(["nina", "nina", "other", "tag"]) }] : [])) });
    // 自分だけの企画・みんなが見られる企画。同じ素材を 2 回入れることもある
    await db.dossier.createMany({ data: ["private", "clearance"].map((viewMode) => ({ id: viewMode, title: viewMode, ownerId: OWNER.id, classification: "internal" as const, viewMode: viewMode as never })) });
    await db.dossierItem.createMany({ data: Array.from({ length: 400 }, (_, i) => ({ dossierId: pick(["private", "clearance"]), kind: "asset_ref" as const, assetId: pick(assets).id, createdById: OWNER.id, sortOrder: i })) });
    for (const level of LEVELS) {
      const rows = await lib.withClearance(level, (tx) => tx.$queryRaw<{ day: string }[]>`
        SELECT (((a."canonicalDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date)::text AS day
        FROM "Asset" a JOIN "SourceRecord" sr ON sr."assetId" = a.id
        WHERE a."canonicalDate" IS NOT NULL AND sr.publisher LIKE 'Talk (Sony Music)%' GROUP BY 1 ORDER BY 1 DESC`);
      days.set(level, rows.map((x) => x.day));
    }
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  it.each(LEVELS)("トークの日とクリップの数: %s", async (clearance) => {
    expect(days.get(clearance)!.length).toBeGreaterThan(50);
    for (const { id } of [OWNER, MEMBER]) {
      const user = { id, clearance };
      const pages = [await clips.listMaterialClipProgress(user, "talk", { page: 1 }), await clips.listMaterialClipProgress(user, "talk", { page: 2 })];
      const got = pages.flatMap((p) => p.items);
      expect(got.map((i) => i.itemKey)).toEqual(days.get(clearance));
      expect(got[0]).toMatchObject({ itemDate: got[0].itemKey, itemTitle: `トーク ${got[0].itemKey}`, automatic: true });
      const want = await lib.withSession(user, (tx) => tx.$queryRaw<{ day: string; n: number; ids: string[]; texts: string[] | null }[]>`
        SELECT (((a."canonicalDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date)::text AS day,
               sum((SELECT count(*) FROM "DossierItem" di WHERE di."assetId" = a.id AND di.kind = 'asset_ref'))::int AS n,
               array_agg(a.id) AS ids, array_agg(a.id) FILTER (WHERE a.kind = 'text') AS texts
        FROM "Asset" a WHERE EXISTS (SELECT 1 FROM "SourceRecord" sr WHERE sr."assetId" = a.id AND sr.publisher LIKE 'Talk (Sony Music)%')
        GROUP BY 1`);
      const byDay = new Map(want.map((w) => [w.day, w]));
      expect(got.map((i) => [i.itemKey, i.clipCount])).toEqual(got.map((i) => [i.itemKey, byDay.get(i.itemKey)!.n]));
      for (const i of got) expect(byDay.get(i.itemKey)!.texts ?? byDay.get(i.itemKey)!.ids).toContain(i.assetId);
    }
  });

  it.each(LEVELS)("本人のブログ: %s", async (clearance) => {
    const want = await lib.withClearance(clearance, (tx) => tx.asset.findMany({
      where: { kind: "text", sourceRecords: { some: { url: { contains: "/diary/detail/" } } }, entities: { some: { entity: { type: "person", canonicalName: "坂井新奈" } } } },
      select: { id: true },
    }));
    const got = await blogs.listBlogQuoteProgress({ id: OWNER.id, clearance, role: "admin" });
    expect(want.length).toBeGreaterThan(5);
    expect(got.map((b) => b.assetId).sort()).toEqual(want.map((a) => a.id).sort());
  });
});
