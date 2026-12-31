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
});
