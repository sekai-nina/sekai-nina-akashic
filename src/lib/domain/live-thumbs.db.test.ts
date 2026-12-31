/**
 * ライブの絵を、本番と同じ RLS をかけた実 DB で確かめる (署名つき URL だけ偽物)。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

const VIEWER = { id: "viewer", role: "viewer", clearance: "restricted" };
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/r2/videos", async (original) => ({ ...(await original<object>()), signPlaybackUrl: async (key: string) => `https://signed.example.com/${key}` }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;

describe.skipIf(!ADMIN_URL)("ライブの絵 (ローカル DB)", () => {
  let f: FitanDb;
  let thumbs: typeof import("./live-thumbs");
  let lib: typeof import("@/lib/db");

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_live_thumbs");
    [thumbs, lib] = await Promise.all([import("./live-thumbs"), import("@/lib/db")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  beforeEach(async () => {
    await f.reset();
    for (const [id, classification] of [["live", "internal"], ["himitsu", "confidential"]] as const) {
      await f.db.dossier.create({ data: { id: `d-${id}`, title: id, ownerId: OWNER.id, classification: "internal", viewMode: "clearance", editMode: "clearance" } });
      await f.db.live.create({ data: { id, name: `見本 ${id}`, classification, dossierId: `d-${id}`, createdById: OWNER.id } });
      await f.db.liveThumb.createMany({ data: [0, 1].map((n) => ({ id: `${id}-${n}`, liveId: id, key: `live-thumbs/${id}/${n}.webp`, caption: `絵${n}`, sortOrder: n })) });
    }
  });

  it("RLS: 親のライブの機密に従い、クリアランスが無ければ 0 行。上の機密のライブには足せず、直せず、消せない", async () => {
    const count = (c: string) => lib.withClearance(c, (tx) => tx.liveThumb.count());
    expect([await lib.prisma.liveThumb.count(), await count("public"), await count("internal"), await count("confidential")]).toEqual([0, 0, 2, 4]);
    await expect(lib.withClearance("internal", (tx) => tx.liveThumb.create({ data: { liveId: "himitsu", key: "x" } }))).rejects.toThrow(/row-level security/);
    const [changed, gone] = await lib.withClearance("internal", async (tx) => [
      await tx.liveThumb.updateMany({ where: { liveId: "himitsu" }, data: { sortOrder: 9 } }),
      await tx.liveThumb.deleteMany({ where: { liveId: "himitsu" } }),
    ]);
    expect([changed.count, gone.count]).toEqual([0, 0]);
  });

  it("見えるのは admin / member だけ。置き場所は渡さず、期限つきの URL だけ", async () => {
    expect([await thumbs.listLiveCovers(VIEWER as never), await thumbs.listLiveThumbs(VIEWER as never, "live")]).toEqual([{}, []]);
    expect(await thumbs.listLiveThumbs(MEMBER as never, "himitsu")).toEqual([]);
    const covers = await thumbs.listLiveCovers(MEMBER as never);
    expect(Object.keys(covers)).toEqual(["live"]);
    expect(covers.live).toMatchObject({ id: "live-0", url: "https://signed.example.com/live-thumbs/live/0.webp", chosen: false, fromVideo: true });
    expect(covers.live).not.toHaveProperty("key");
  });

  it("写真は、アセットが見える人にだけ出る", async () => {
    await f.db.asset.create({ data: { id: "shashin", kind: "image", title: "写真", classification: "confidential", thumbnailUrl: "https://img.example.com/a.webp", storageProvider: "gdrive", storageKey: "x" } });
    await f.db.liveThumb.create({ data: { id: "photo", liveId: "live", assetId: "shashin", caption: "写真", sortOrder: 5 } });
    expect((await thumbs.listLiveThumbs(MEMBER as never, "live")).map((t) => t.id)).toEqual(["live-0", "live-1"]);
    expect((await thumbs.listLiveThumbs(OWNER as never, "live")).map((t) => [t.id, t.fromVideo])).toEqual([["live-0", true], ["live-1", true], ["photo", false]]);
    // 選んだ写真が見えない人には、次の絵が一覧に出る
    await thumbs.chooseLiveThumb(OWNER as never, "live", "photo");
    expect([(await thumbs.listLiveCovers(OWNER as never)).live.id, (await thumbs.listLiveCovers(MEMBER as never)).live.id]).toEqual(["photo", "live-0"]);
  });

  it("選ぶと一覧の 1 枚が替わり、選び直しても 1 つだけ。null で自動に戻る。前の選択が記録に残る", async () => {
    const cover = async () => (await thumbs.listLiveCovers(MEMBER as never)).live.id;
    await thumbs.chooseLiveThumb(MEMBER as never, "live", "live-1");
    expect(await cover()).toBe("live-1");
    await thumbs.chooseLiveThumb(MEMBER as never, "live", "live-0");
    expect([await cover(), await f.db.liveThumb.count({ where: { chosenAt: { not: null } } })]).toEqual(["live-0", 1]);
    await thumbs.chooseLiveThumb(MEMBER as never, "live", null);
    expect([await cover(), await f.db.liveThumb.count({ where: { chosenAt: { not: null } } })]).toEqual(["live-0", 0]);
    const logs = await f.db.auditLog.findMany({ where: { action: "live.thumb.choose" }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => l.metadata)).toEqual([{ before: null, after: "live-1" }, { before: "live-1", after: "live-0" }, { before: "live-0", after: null }]);
  });

  it("ほかのライブの絵・見えないライブ・viewer は断る", async () => {
    await f.db.live.update({ where: { id: "himitsu" }, data: { classification: "internal" } });
    await expect(thumbs.chooseLiveThumb(MEMBER as never, "live", "himitsu-0")).rejects.toThrow("見つかりません");
    await f.db.live.update({ where: { id: "himitsu" }, data: { classification: "confidential" } });
    await expect(thumbs.chooseLiveThumb(MEMBER as never, "himitsu", "himitsu-0")).rejects.toThrow("見つかりません");
    await expect(thumbs.chooseLiveThumb(VIEWER as never, "live", "live-1")).rejects.toThrow("編集できる人");
  });
});
