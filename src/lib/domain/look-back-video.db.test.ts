/**
 * 動画を見ながらのクリップ・見た記録・「クリップし切った」を、本番と同じ RLS をかけた実 DB で確かめる (docs/look-back-design.md「動画」)。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHOR_ROLE_LABEL, NINA_ENTITY_ID } from "@/lib/nina";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const VIEWER = { id: "viewer", role: "viewer", clearance: "internal" };

describe.skipIf(!ADMIN_URL)("動画を見返す (ローカル DB)", () => {
  let f: FitanDb;
  let clips: typeof import("./clips");
  let reads: typeof import("./reading-marks");
  let progress: typeof import("./material-clip-progress");
  let watch: typeof import("./watch-marks");
  let videos: typeof import("./watch-videos");
  let table: typeof import("./look-back-progress");
  let more: typeof import("./look-back-more");

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_look_back_video");
    [clips, reads, progress, watch, videos, table, more] = await Promise.all([import("./clips"), import("./reading-marks"), import("./material-clip-progress"), import("./watch-marks"), import("./watch-videos"), import("./look-back-progress"), import("./look-back-more")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));
  beforeEach(async () => {
    await f.reset();
    await f.db.$executeRaw`TRUNCATE "DataSource", "ClipViewpoint", "MaterialClipStatus" CASCADE`;
    await f.db.dataSource.create({ data: { key: "official_ch", name: "公式チャンネル", kind: "youtube", itemRule: "source_url", publisherPattern: "日向坂46公式チャンネル", classification: "public" } });
    await f.db.clipViewpoint.createMany({ data: [{ id: "material", name: "記事の素材" }, { id: "meigen", name: "名言" }] });
    await f.db.asset.createMany({
      data: [
        { id: "drama", title: "見本の番組" },
        { id: "zenpen", title: "見本のライブの全編" },
        { id: "secret", title: "見せない番組", classification: "confidential" as const },
      ].map((a) => ({ kind: "video" as const, durationSec: 600, storageProvider: "gdrive" as const, storageKey: a.id, classification: "internal" as const, ...a })),
    });
    await f.db.asset.create({ data: { id: "bun", kind: "text", title: "見本の文", classification: "internal" } });
    await f.db.asset.create({ data: { id: "yt", kind: "video", title: "見本の公式の動画", classification: "internal", sourceRecords: { create: { sourceKind: "url", url: "https://www.youtube.com/watch?v=mihonof0001", publisher: "日向坂46公式チャンネル", title: "見本" } } } });
    await f.db.dossier.create({ data: { id: "kikaku", title: "ライブの企画", ownerId: OWNER.id, classification: "internal", viewMode: "clearance", editMode: "clearance" } });
    await f.db.live.create({ data: { id: "live", name: "見本のライブ", classification: "internal", dossierId: "kikaku", createdById: OWNER.id, performances: { create: { date: "2026-11-03", sortOrder: 0 } } } });
    await f.db.liveSongClip.create({ data: { liveId: "live", date: "2026-11-03", position: 0, title: "曲", videoAssetId: "zenpen", startMs: 60_000, key: "live-songs/x/1.mp4", sizeBytes: 1, durationMs: 100_000, headMs: 0, endMs: 90_000 } });
  });

  const marksOf = async (user: { id: string; clearance: string }, id: string) => (await watch.listVideoMarks(user, [{ id }])).marks[id];

  it("時刻つきのクリップを足す・直す・消す。時刻だけでも残せて、時刻の順に並ぶ", async () => {
    const late = await clips.createClip(MEMBER, { assetId: "drama", startSec: 300, endSec: 320, note: "あとの方" });
    const early = await clips.createClip(MEMBER, { assetId: "drama", startSec: 12 });
    await clips.createClip(MEMBER, { assetId: "drama", note: "時刻なし" });
    const list = async () => (await watch.listVideoMarks(OWNER, [{ id: "drama" }])).clips.drama?.map((c) => [c.start, c.end, c.note]);
    expect(await list()).toEqual([[12, null, ""], [300, 320, "あとの方"], [null, null, "時刻なし"]]);
    expect(await marksOf(OWNER, "drama")).toMatchObject({ clips: 3, clippedAt: expect.any(String), readAt: null });
    await clips.updateMediaClip(OWNER, early.id, { note: "直した", startSec: 330, endSec: null });
    await clips.deleteClips(MEMBER, [late.id]);
    expect(await list()).toEqual([[330, null, "直した"], [null, null, "時刻なし"]]);
    // 企画に移しても、動画の側には残って見える (そこでは直せない)
    await f.db.dossierItem.update({ where: { id: early.id }, data: { dossierId: "kikaku" } });
    expect((await watch.listVideoMarks(OWNER, [{ id: "drama" }])).clips.drama[0]).toMatchObject({ id: early.id, start: 330, editable: false });
    await expect(clips.updateMediaClip(OWNER, early.id, { note: "", startSec: 1, endSec: null })).rejects.toThrow("見つかりません");
  });

  it("おかしい時刻・動画でない素材・見えない素材・編集できない人は断る", async () => {
    for (const range of [{ startSec: 700 }, { startSec: 20, endSec: 10 }, { startSec: null, endSec: 10 }, { startSec: -1 }]) await expect(clips.createClip(MEMBER, { assetId: "drama", ...range })).rejects.toThrow();
    await expect(clips.createClip(MEMBER, { assetId: "bun", startSec: 3 })).rejects.toThrow("動画と音声だけ");
    await expect(clips.createClip(MEMBER, { assetId: "secret", startSec: 3 })).rejects.toThrow();
    await expect(clips.createClip(VIEWER, { assetId: "drama", startSec: 3 })).rejects.toThrow();
    await expect(clips.createMessageClip(MEMBER, { assetIds: ["drama", "zenpen"], startSec: 3 })).rejects.toThrow("1 件だけ");
    expect(await f.db.dossierItem.count()).toBe(0);
    await clips.createMessageClip(MEMBER, { assetIds: ["drama"], startSec: 3, endSec: 8 });
    expect(await f.db.dossierItem.findFirstOrThrow()).toMatchObject({ mediaStartSec: 3, mediaEndSec: 8 });
  });

  it("見た・続きの時刻は本人だけ。途中で離れても見た日時は残り、手で外せる", async () => {
    const save = (over: object) => reads.saveReadingMark(MEMBER, { shelf: "video", itemKey: "drama", read: false, position: 0, via: "", ...over });
    expect(await save({ position: 125 })).toBe(true);
    expect(await marksOf(MEMBER, "drama")).toMatchObject({ position: 125, readAt: null, seenAt: expect.any(String) });
    expect(await marksOf(OWNER, "drama")).toMatchObject({ position: 0, readAt: null, seenAt: null });
    await save({ read: true });
    await save({ position: 40 });
    expect(await marksOf(MEMBER, "drama")).toMatchObject({ position: 40, readAt: expect.any(String) });
    await save({ unread: true });
    expect(await marksOf(MEMBER, "drama")).toMatchObject({ position: 0, readAt: null });
    for (const itemKey of ["secret", "bun", "nothing"]) expect(await save({ itemKey, read: true })).toBe(false);
  });

  it("「クリップし切った」は観点ごと・1 本ごと。収集元の無い動画にも付く", async () => {
    await progress.setVideoClipProgress(MEMBER, "drama", true, "meigen");
    await progress.setVideoClipProgress(MEMBER, "zenpen", true, "material");
    await progress.setVideoClipProgress(MEMBER, "yt", true, "material");
    expect(Object.keys((await marksOf(OWNER, "drama")).done)).toEqual(["meigen"]);
    expect(Object.keys((await marksOf(OWNER, "zenpen")).done)).toEqual(["material"]);
    expect(Object.keys((await marksOf(OWNER, "yt")).done)).toEqual(["material"]);
    await progress.setVideoClipProgress(OWNER, "drama", false, "meigen");
    expect((await marksOf(OWNER, "drama")).done).toEqual({});
    await expect(progress.setVideoClipProgress(MEMBER, "secret", true, "meigen")).rejects.toThrow("見つかりません");
  });

  it("「どこまで済んだか」は、印と同じ 1 件ずつを数え、見えないものは数えない", async () => {
    await f.db.dataSource.createMany({
      data: [
        { key: "blog", name: "ブログ", kind: "blog", itemRule: "blog_url", publisherPattern: "日向坂46公式ブログ%", classification: "public" },
        { key: "talk", name: "トーク", kind: "talk", itemRule: "talk_date", publisherPattern: "見本のトーク%", classification: "public" },
        { key: "magazine", name: "雑誌", kind: "other", itemRule: "manual", classification: "public" },
      ],
    });
    await f.db.entity.create({ data: { id: NINA_ENTITY_ID, type: "person", canonicalName: "坂井新奈", normalizedName: "坂井新奈" } });
    const blog = (id: string, title: string, over: object = {}) =>
      f.db.asset.create({ data: { id, kind: "text", title, canonicalDate: new Date(`2026-11-0${id.at(-1)}T00:00:00Z`), classification: "internal", ...over, entities: { create: { entityId: NINA_ENTITY_ID, roleLabel: AUTHOR_ROLE_LABEL } }, sourceRecords: { create: { sourceKind: "url", url: `https://www.hinatazaka46.com/s/official/diary/detail/${id.at(-1)}`, publisher: "日向坂46公式ブログ", title, publishedAt: new Date(`2026-11-0${id.at(-1)}T00:00:00Z`) } } } });
    await Promise.all([blog("blog1", "いち"), blog("blog2", "に"), blog("blog3", "見せない", { classification: "restricted" })]);
    const rowOf = async (user: { id: string; role: string; clearance: string }, key: string) => (await table.listProgress(user, 0)).find((r) => r.key === key);
    expect(await rowOf(MEMBER, "blog")).toMatchObject({ total: 2, done: {}, light: { material: 0, meigen: 0 } });
    expect(await rowOf(OWNER, "blog")).toMatchObject({ total: 3 });
    expect((await rowOf(MEMBER, "blog"))!.next.material).toMatch(/id=blog1&state=undone&vp=material/);
    // クリップだけなら薄い色。印を付けると済みへ移り、残りの 1 件目が進む
    await clips.createClip(MEMBER, { assetId: "blog1", note: "見本" });
    expect(await rowOf(MEMBER, "blog")).toMatchObject({ clipped: 1, light: { material: 1, meigen: 1 } });
    await progress.setMaterialClipProgress(MEMBER, "blog", "asset:blog1", true);
    const after = await rowOf(MEMBER, "blog");
    expect(after).toMatchObject({ done: { material: 1 }, light: { material: 0, meigen: 1 } });
    expect(after!.next.material).toMatch(/id=blog2/);
    // 動画とライブの公演
    await progress.setVideoClipProgress(MEMBER, "yt", true, "meigen");
    await progress.setVideoClipProgress(MEMBER, "zenpen", true, "material");
    expect(await rowOf(MEMBER, "official")).toMatchObject({ total: 1, done: { meigen: 1 }, next: { material: expect.stringContaining("/watch/official/yt") } });
    expect(await rowOf(MEMBER, "live")).toMatchObject({ total: 1, unit: "公演", done: { material: 1 }, next: { meigen: "/lives/live/watch?v=zenpen" } });
    expect(await rowOf(VIEWER, "live")).toBeUndefined();
    // 坂井新奈のトークが無い日に付けた印も落とさない
    await f.db.materialClipStatus.create({ data: { dataSourceKey: "talk", itemKey: "2026-10-06", done: true, updatedById: OWNER.id, classification: "internal" } });
    expect(await rowOf(MEMBER, "talk")).toMatchObject({ total: 1, done: { material: 1 }, next: { meigen: "/look-back/talk/day/2026-10-06" } });
    expect(await rowOf(MEMBER, "magazine")).toBeUndefined();
    // 新奈の名前が出ないブログに、素材の画面から付けた印も、付いている間だけ数える
    await f.db.entity.create({ data: { id: "other", type: "person", canonicalName: "見本メンバー", normalizedName: "見本メンバー" } });
    await blog("blog4", "よん");
    await f.db.assetEntity.updateMany({ where: { assetId: "blog4" }, data: { entityId: "other" } });
    expect(await rowOf(MEMBER, "mention")).toBeUndefined();
    await progress.setMaterialClipProgress(MEMBER, "blog", "asset:blog4", true);
    expect(await rowOf(MEMBER, "mention")).toMatchObject({ total: 1, done: { material: 1 }, next: { meigen: "/assets/blog4" } });
    expect(await table.listProgressEntries(MEMBER, "mention", "material")).toMatchObject([{ title: "よん", date: "2026-11-04", done: true, asset: { id: "blog4" } }]);
    await progress.setMaterialClipProgress(MEMBER, "blog", "asset:blog4", false);
    expect(await rowOf(MEMBER, "mention")).toBeUndefined();
  });

  it("雑誌と TikTok も、一覧・1 件・表の数がそろう。見えないものと、新奈に関わらない TikTok は出ない", async () => {
    await f.db.dataSource.createMany({
      data: [
        { key: "magazine", name: "雑誌", kind: "magazine", itemRule: "source_url", publisherPattern: "見本の誌%", classification: "public" },
        { key: "tiktok", name: "TikTok", kind: "sns", itemRule: "source_url", publisherPattern: "TikTok%", classification: "public" },
      ],
    });
    await f.db.entity.create({ data: { id: NINA_ENTITY_ID, type: "person", canonicalName: "坂井新奈", normalizedName: "坂井新奈" } });
    const add = (id: string, kind: "text" | "image" | "video", title: string, url: string, publisher: string, over: object = {}) =>
      f.db.asset.create({ data: { id, kind, title, canonicalDate: new Date("2026-11-08T00:00:00Z"), classification: "internal", mentionsNina: true, sourceRecords: { create: { sourceKind: "url", url, publisher, title } }, ...over } });
    await add("fuyu", "text", "見本の誌 冬", "https://example.com/fuyu", "見本の誌");
    await add("p2", "image", "見本の誌 冬 p.002", "https://example.com/fuyu", "見本の誌", { mentionsNina: false });
    await add("cover", "image", "見本の誌 冬 表紙", "https://example.com/fuyu", "見本の誌", { mentionsNina: false });
    await add("himitsu", "image", "見本の誌 冬 p.003", "https://example.com/fuyu", "見本の誌", { mentionsNina: false, classification: "restricted" });
    await add("kakushi", "text", "見本の誌 別冊", "https://example.com/bessatsu", "見本の誌", { classification: "restricted" });
    await add("tt1", "video", "見本の短い動画", "https://www.tiktok.com/@mihon/video/1", "TikTok", { durationSec: 30, storageProvider: "gdrive", storageKey: "tt1" });
    await add("tt2", "video", "関わりのない動画", "https://www.tiktok.com/@mihon/video/2", "TikTok", { durationSec: 30, storageProvider: "gdrive", storageKey: "tt2", mentionsNina: false });
    const rowsOf = async (user: typeof MEMBER) => (await more.listMoreRows(user, ["magazine"])).magazine!;
    const rows = await rowsOf(MEMBER);
    expect(rows).toMatchObject([{ title: "見本の誌 冬", clips: 0, done: {} }]);
    expect(await rowsOf(OWNER)).toHaveLength(2);
    const key = rows[0].key;
    expect((await more.getMoreItem(MEMBER, "magazine", key))!.pieces.map((p) => p.time)).toEqual(["表紙", "p.002"]);
    const hidden = (await rowsOf(OWNER)).find((r) => r.key !== key)!.key;
    expect(await more.getMoreItem(MEMBER, "magazine", hidden)).toBeNull();

    const rowOf = async (k: string) => (await table.listProgress(MEMBER, 0)).find((r) => r.key === k);
    await clips.createMessageClip(MEMBER, { assetIds: ["p2"] });
    expect(await rowOf("magazine")).toMatchObject({ total: 1, done: {}, light: { material: 1 } });
    await progress.setMaterialClipProgress(MEMBER, "magazine", key, true);
    expect(await rowOf("magazine")).toMatchObject({ total: 1, done: { material: 1 }, light: { material: 0 } });
    expect((await rowsOf(MEMBER))[0]).toMatchObject({ clips: 1, done: { material: expect.any(String) } });

    // 本文の素材に言葉なしで入れたものも、1 件の画面に出る
    await clips.createClip(MEMBER, { assetId: "fuyu", note: "まるごと" });
    expect((await more.getMoreItem(MEMBER, "magazine", key))!.loose).toMatchObject([{ text: "", note: "まるごと" }]);

    expect(await rowOf("tiktok")).toMatchObject({ total: 1, next: { material: expect.stringContaining("/watch/tiktok/tt1") } });
    await progress.setVideoClipProgress(MEMBER, "tt1", true, "material");
    expect(await rowOf("tiktok")).toMatchObject({ done: { material: 1 } });
    // ふぃたんが読む 1 件ずつの一覧も、同じ 1 件を同じ印で数える
    expect(await table.listProgressEntries(OWNER, "tiktok", "material")).toMatchObject([{ asset: { id: "tt1" }, done: true }]);
    expect(await table.listProgressEntries(OWNER, "tiktok", "meigen")).toMatchObject([{ asset: { id: "tt1" }, done: false }]);
    expect(await table.listProgressEntries(OWNER, "nothing", "material")).toEqual([]);
  });

  it("あとから機密を上げた全編のクリップは、見えない人のライブの画面に出ない", async () => {
    await clips.createClip(MEMBER, { assetId: "zenpen", startSec: 70, note: "あとで見せなくなる所" });
    expect((await watch.listVideoMarks(MEMBER, [{ id: "zenpen" }])).clips.zenpen).toHaveLength(1);
    await f.db.asset.update({ where: { id: "zenpen" }, data: { classification: "restricted" } });
    expect((await watch.listVideoMarks(MEMBER, [{ id: "zenpen" }])).clips).toEqual({});
    expect((await watch.listVideoMarks(OWNER, [{ id: "zenpen" }])).clips.zenpen).toHaveLength(1);
  });

  it("クリップの時刻から開く先は、ライブの全編なら曲の画面、並べていない動画なら素材", async () => {
    expect(await videos.momentTarget(MEMBER, "zenpen", 75)).toBe("/lives/live/watch?v=zenpen&t=75");
    expect(await videos.momentTarget(VIEWER, "zenpen", 75)).toBe("/assets/zenpen");
    expect(await videos.momentTarget(MEMBER, "yt", 75)).toBe("/watch/official/yt?t=75");
    expect(await videos.momentTarget(MEMBER, "drama", 75)).toBe("/assets/drama");
  });
});
