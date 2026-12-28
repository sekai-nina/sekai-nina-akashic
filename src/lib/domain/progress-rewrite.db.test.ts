/**
 * 進捗の問い合わせの書き換え (2026-12-27) で、出るものが変わっていないことを、本番と同じ RLS をかけた実 DB で確かめる。
 *
 * - トークのある日の一覧 (`deriveItems`)・日ごとのクリップの数 (`listMaterialClipProgress`) … 全件を JOIN する書き方と同じ
 * - ソースごとの件数と最新日 (`getSourceItemStats`) … RLS 越しに導出して数えたものと同じ
 * - 日ごとの画面の移動先 (`getAdjacentTalkDays`・`getNextUnfinishedTalkDay`) … 全期間の日を集めて選ぶ書き方と同じ
 * - 本人ブログの一覧 (`listBlogQuoteProgress`) … RLS 越しに条件を全部当てる書き方と同じ
 *
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NINA_ENTITY_ID } from "@/lib/nina";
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
  let coverage: typeof import("./coverage");
  let talk: typeof import("./talk-day");
  const days = new Map<string, string[]>();

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_progress_rewrite");
    await f.reset();
    lib = await import("@/lib/db");
    clips = await import("./material-clip-progress");
    blogs = await import("./blog-quotes");
    coverage = await import("./coverage");
    talk = await import("./talk-day");
    const { db } = f;
    const r = rng(20261227);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    await db.dataSource.createMany({ data: [{ id: "ds", key: "talk", name: "トーク", kind: "talk", itemRule: "talk_date", publisherPattern: "Talk (Sony Music)%", classification: "public" }] });
    await db.entity.createMany({ data: [["nina", "person", "坂井新奈"], [NINA_ENTITY_ID, "person", "本人"], ["other", "person", "別の人"], ["tag", "tag", "坂井新奈"]].map(([id, type, name]) => ({ id, type: type as never, canonicalName: name, normalizedName: name })) });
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
    await db.assetEntity.createMany({ data: assets.filter((_, i) => i % 23 === 0).map((a) => ({ assetId: a.id, entityId: NINA_ENTITY_ID })) });
    await db.asset.updateMany({ where: { id: { in: assets.filter((_, i) => i % 31 === 0).map((a) => a.id) } }, data: { mentionsNina: true } });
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

  it.each([...LEVELS, "unknown"])("ソースごとの件数と最新日: %s", async (clearance) => {
    const base = { id: "x", titlePattern: null, active: true };
    const sources = [
      { ...base, key: "blog", itemRule: "blog_url" as const, publisherPattern: "日向坂46公式ブログ%" },
      { ...base, key: "two", itemRule: "source_url" as const, publisherPattern: "Lemino%|日向坂46%" },
      { ...base, key: "none", itemRule: "source_url" as const, publisherPattern: "SHOWROOM%" },
      { ...base, key: "any", itemRule: "source_url" as const, publisherPattern: null },
      { ...base, key: "titled", itemRule: "source_url" as const, publisherPattern: null, titlePattern: "%1'%|#_ %" },
      { ...base, key: "talk", itemRule: "talk_date" as const, publisherPattern: "Talk (Sony Music)%" },
      { ...base, key: "manual", itemRule: "manual" as const, publisherPattern: null },
      { ...base, key: "off", itemRule: "source_url" as const, publisherPattern: null, active: false },
    ];
    const want: Record<string, { count: number; latestDate: string | null }> = {};
    for (const s of sources.slice(0, 6)) {
      const items = await lib.withClearance(clearance, (tx) => coverage.deriveItems(tx, s));
      const dates = items.flatMap((i) => coverage.toDateOnlyString(i.itemDate) ?? []).sort();
      want[s.key] = { count: items.length, latestDate: dates.at(-1) ?? null };
    }
    expect(await (await coverage.getSourceItemStats(sources, clearance)).latest).toEqual(want);
    if (clearance !== "unknown") expect(want.any.count).toBeGreaterThan(50);
  });

  it.each(LEVELS)("日ごとの画面の移動先: %s", async (clearance) => {
    const rows = await lib.withClearance(clearance, (tx) => tx.$queryRaw<{ day: string; focus: boolean }[]>`
      SELECT (((a."canonicalDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date)::text AS day,
             bool_or(a."mentionsNina" OR EXISTS (SELECT 1 FROM "AssetEntity" ae WHERE ae."assetId" = a.id AND ae."entityId" = ${NINA_ENTITY_ID})) AS focus
      FROM "Asset" a JOIN "SourceRecord" sr ON sr."assetId" = a.id
      WHERE a."canonicalDate" IS NOT NULL AND sr.publisher LIKE 'Talk (Sony Music)%' GROUP BY 1 ORDER BY 1`);
    const all = rows.map((x) => x.day);
    const focus = rows.filter((x) => x.focus).map((x) => x.day);
    expect(focus.length).toBeGreaterThan(5);
    expect(focus.length).toBeLessThan(all.length);
    // 済の日を、本人のいる日から 1 つおきに
    const done = new Set(focus.filter((_, i) => i % 2));
    await f.db.materialClipStatus.deleteMany({ where: { dataSourceKey: "talk" } });
    await f.db.materialClipStatus.createMany({ data: [...done].map((itemKey) => ({ dataSourceKey: "talk", itemKey, done: true, classification: "public" as const })) });
    // 全部の日を見る。1 日ずつ待つと CI で 5 秒を超えるので、4 日ずつ並べる
    const days = ["2026-07-01", ...all, "2026-12-31"];
    for (let i = 0; i < days.length; i += 4) {
      const chunk = days.slice(i, i + 4);
      const got = await Promise.all(chunk.map(async (day) => {
        const [near, nextUnfinished] = await Promise.all([talk.getAdjacentTalkDays(clearance, day), talk.getNextUnfinishedTalkDay(clearance, day)]);
        return { day, ...near, nextUnfinished };
      }));
      expect(got).toEqual(chunk.map((day) => ({
        day,
        newer: all.find((d) => d > day) ?? null,
        older: all.filter((d) => d < day).at(-1) ?? null,
        nextUnfinished: focus.filter((d) => d < day && !done.has(d)).at(-1) ?? null,
      })));
    }
    // 済が 1 つも無い・全部済
    const mark = (itemKey: string) => ({ dataSourceKey: "talk", itemKey, done: true, classification: "public" as const });
    await f.db.materialClipStatus.updateMany({ where: { dataSourceKey: "talk" }, data: { done: false } });
    expect(await talk.getNextUnfinishedTalkDay(clearance, "2026-12-31")).toBe(focus.at(-1));
    await f.db.materialClipStatus.createMany({ data: focus.filter((d) => !done.has(d)).map(mark) });
    await f.db.materialClipStatus.updateMany({ where: { dataSourceKey: "talk" }, data: { done: true } });
    expect(await talk.getNextUnfinishedTalkDay(clearance, "2026-12-31")).toBeNull();
    // CI が混むと 5 秒を超える。時間切れのテストは裏で動き続け、次の権限のテストの表を書き換えてしまう
  }, 30_000);
});
