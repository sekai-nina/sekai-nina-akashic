/**
 * 動画のページの一覧が閲覧者の機密の段を通り、トークが混ざらないことを、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
// React.cache はサーバー描画の外では覚えないが、テストの版では無いことがある
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), cache: (f: unknown) => f }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const LEVELS = ["public", "internal", "confidential", "restricted"] as const;

describe.skipIf(!ADMIN_URL)("動画のページの一覧 (ローカル DB)", () => {
  let f: FitanDb;
  let watch: typeof import("./watch-videos");
  let tag: typeof import("./watch-tag");
  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "watch_videos");
    [watch, tag] = await Promise.all([import("./watch-videos"), import("./watch-tag")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  beforeEach(async () => {
    await f.reset();
    const video = (id: string, title: string, classification: (typeof LEVELS)[number], publisher?: string) =>
      f.db.asset.create({
        data: {
          id, title, classification, kind: "video", storageProvider: "gdrive", storageKey: `drive-${id}`, canonicalDate: new Date("2026-11-10T03:00:00Z"), durationSec: 1500,
          sourceRecords: publisher ? { create: { sourceKind: "url", title, publisher, url: "https://example.com/x" } } : undefined,
        },
      });
    for (const [i, level] of LEVELS.entries()) await video(`w_${level}`, `日向坂で会いましょう【見本 ${i}】#${10 + i}`, level);
    await video("w_talk", "見本のトーク SHOWROOM", "public", "トーク");
    await video("w_other", "見本の個人の動画", "public");
  });
  const ids = async (clearance: string) => (await watch.listWatchVideos(clearance)).map((v) => v.id).sort();

  it("自分の段までの動画だけが並び、トークと関係の無い動画は出ない", async () => {
    expect(await ids("public")).toEqual(["w_public"]);
    expect(await ids("internal")).toEqual(["w_internal", "w_public"]);
    expect(await ids("restricted")).toEqual(["w_confidential", "w_internal", "w_public", "w_restricted"]);
  });

  it("Drive の番号も、見えない素材のものは返さない", async () => {
    expect(await watch.watchDriveFile("internal", "w_public")).toBe("drive-w_public");
    expect(await watch.watchDriveFile("internal", "w_confidential")).toBeNull();
  });

  it("素材の画面から入れると並び、トークは入れても並ばない。見えない素材には付けられない", async () => {
    const me = { id: OWNER.id, clearance: "internal" };
    expect(await tag.setWatchGroup(me, "w_other", "tv")).toBe(true);
    expect((await watch.listWatchVideos("internal")).find((v) => v.id === "w_other")?.group).toBe("tv");
    await tag.setWatchGroup(me, "w_other", "showroom");
    expect((await watch.listWatchVideos("internal")).find((v) => v.id === "w_other")?.group).toBe("showroom");
    await tag.setWatchGroup(me, "w_other", null);
    expect(await ids("internal")).not.toContain("w_other");
    await tag.setWatchGroup(me, "w_talk", "tv");
    expect(await ids("internal")).not.toContain("w_talk");
    expect(await tag.setWatchGroup(me, "w_restricted", "tv")).toBe(false);
  });

  it("ミニライブ: ライブの側に出て、前に付けた印が残る。viewer には出さない", async () => {
    const add = (id: string, title: string, day: string) =>
      f.db.asset.create({ data: { id, title, classification: "internal", kind: "video", storageProvider: "gdrive", storageKey: `drive-${id}`, canonicalDate: new Date(`${day}T00:00:00+09:00`) } });
    await f.db.dataSource.upsert({ where: { key: "official_ch" }, update: {}, create: { key: "official_ch", name: "公式", kind: "youtube", itemRule: "source_url", classification: "internal" } as never });
    await f.db.clipViewpoint.upsert({ where: { id: "material" }, update: {}, create: { id: "material", name: "記事の素材" } });
    await add("m_fixed", "2026-11-08 18thシングル「見本」ミニライブ（定点）", "2026-11-08");
    await add("m_full", "18thシングル「見本」ミニライブ", "2026-11-01");
    const tag = await f.db.entity.create({ data: { type: "tag", canonicalName: "ライブ", normalizedName: "ライブ" } });
    await f.db.assetEntity.create({ data: { assetId: "m_full", entityId: tag.id } });
    await f.db.live.create({ data: { id: "l18", name: "18thシングル「見本」ミニライブ", createdBy: { connect: { id: OWNER.id } }, dossier: { create: { title: "見本の企画", ownerId: OWNER.id } }, performances: { create: [{ date: "2026-11-01", venue: "" }] } } });
    // `/watch/teiten` に並んでいたときに付けた印
    await f.db.materialClipStatus.create({ data: { dataSourceKey: "official_ch", itemKey: "teiten:2026-11-08:live", done: true, classification: "internal", updatedById: OWNER.id } });
    const [{ listVideoMarks }, { listProgress }] = await Promise.all([import("./watch-marks"), import("./look-back-progress")]);
    const me = { id: OWNER.id, clearance: "internal", role: "admin" };
    const viewer = { ...me, role: "viewer" };
    const own = (await watch.listVideosFor(me)).filter((v) => v.group === "minilive");
    expect(own).toMatchObject([{ id: "m_full", live: "l18", others: [{ id: "m_fixed", live: "l18" }] }]);
    expect(await watch.listMiniLiveVideos(me)).toEqual(own);
    expect(await watch.listMiniLiveVideos(viewer)).toEqual([]);
    const { marks } = await listVideoMarks(me, own);
    expect([marks.m_full.done.material, marks.m_fixed.done.material].map(Boolean)).toEqual([false, true]);
    const rows = await listProgress(me, 0);
    expect(rows.find((r) => r.key === "live")).toMatchObject({ total: 2, unit: "本", done: { material: 1 }, next: { material: "/watch/minilive/m_full" } });
    expect(rows.some((r) => r.key === "teiten" || r.key === "official")).toBe(false);
    expect(await watch.momentTarget(me, "m_fixed", 12)).toBe("/watch/minilive/m_fixed?t=12");
    expect((await watch.listVideosFor(viewer)).some((v) => v.group === "minilive")).toBe(false);
    expect((await listProgress(viewer, 0)).some((r) => r.key === "live")).toBe(false);
    expect(await watch.momentTarget(viewer, "m_fixed", 12)).toBe("/assets/m_fixed");
  });

  it("ミーグリの定点: 同じ日の 2 本が 1 行になり、「し切った」はどちらから付けても 1 つ。機密が上の側は混ざらない", async () => {
    const add = (id: string, title: string, classification: (typeof LEVELS)[number], day = "2026-11-08") =>
      f.db.asset.create({ data: { id, title, classification, kind: "video", storageProvider: "gdrive", storageKey: `drive-${id}`, canonicalDate: new Date(`${day}T00:00:00+09:00`) } });
    await add("t_all", "teiten_20261108", "internal");
    await add("t_secret", "teiten_20261101", "confidential", "2026-11-01");
    await f.db.dataSource.upsert({ where: { key: "official_ch" }, update: {}, create: { key: "official_ch", name: "公式", kind: "youtube", itemRule: "source_url", classification: "internal" } as never });
    await f.db.clipViewpoint.upsert({ where: { id: "material" }, update: {}, create: { id: "material", name: "記事の素材" } });
    const [{ listVideoMarks }, { setVideoClipProgress }, { listProgress }] = await Promise.all([import("./watch-marks"), import("./material-clip-progress"), import("./look-back-progress")]);
    const me = { id: OWNER.id, clearance: "internal", role: "admin" };
    const rows = async () => (await watch.listWatchVideos("internal")).filter((v) => v.group === "teiten");
    const table = async () => (await listProgress(me, 0)).find((r) => r.key === "teiten");

    expect(await rows()).toMatchObject([{ id: "t_all", title: "2026年11月8日 ミーグリの定点", date: "2026-11-08", cut: "全体" }]);
    await setVideoClipProgress(me, "t_all", true, "material");
    // あとから「にぃたんの所だけ」が入っても、付けた印はその日に残る
    await add("t_nina", "nitan_teiten_20261108", "internal");
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ id: "t_nina", cut: "にぃたんの所だけ", others: [{ id: "t_all", cut: "全体" }] });
    const { marks } = await listVideoMarks(me, [row]);
    expect([marks.t_nina.done.material, marks.t_all.done.material].every(Boolean)).toBe(true);
    expect(await table()).toMatchObject({ total: 1, done: { material: 1 } });
    await setVideoClipProgress(me, "t_nina", false, "material");
    expect((await table())?.done).toEqual({});
    expect(await watch.momentTarget(me, "t_all", 12)).toBe("/watch/teiten/t_all?t=12");
    await add("t_all2", "日向坂46定点摄像头 261108 [1-6]", "internal");
    expect((await rows())[0].others?.map((v) => v.cut)).toEqual(["全体（1）", "全体（2）"]);
    await expect(setVideoClipProgress(me, "t_secret", true, "material")).rejects.toThrow("見つかりません");
  });
});
