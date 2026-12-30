/**
 * ライブの曲ごとの動画を、本番と同じ RLS をかけた実 DB で確かめる (署名つき URL だけ偽物)。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

const VIEWER = { id: "viewer", role: "viewer", clearance: "restricted" };
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/r2/videos", async (original) => ({ ...(await original<object>()), signPlaybackUrl: async (key: string) => `https://signed.example.com/${key}`, signDownloadUrl: async (key: string, name: string) => `https://signed.example.com/${key}?name=${name}`, headPlaybackObject: async (key: string) => (key.endsWith("-1.mp4") ? null : 1000) }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;

describe.skipIf(!ADMIN_URL)("ライブの曲ごとの動画 (ローカル DB)", () => {
  let f: FitanDb;
  let clips: typeof import("./live-song-clips");
  let lives: typeof import("./lives");
  let lib: typeof import("@/lib/db");

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_live_song_clips");
    [clips, lives, lib] = await Promise.all([import("./live-song-clips"), import("./lives"), import("@/lib/db")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  const row = (liveId: string, position: number) => ({
    id: `${liveId}-${position}`, liveId, date: "2026-11-03", position, title: `曲${position}`, startMs: 60_000, key: `live-songs/${liveId}/himitsu-no-key-${position}.mp4`,
    sizeBytes: 1000, durationMs: 240_000, headMs: 30_000, endMs: 230_000, unsure: position === 1,
  });

  beforeEach(async () => {
    await f.reset();
    for (const [id, classification] of [["live", "internal"], ["himitsu", "confidential"]] as const) {
      await f.db.dossier.create({ data: { id: `d-${id}`, title: id, ownerId: OWNER.id, classification: "internal", viewMode: "clearance", editMode: "clearance" } });
      await f.db.live.create({ data: { id, name: `見本 ${id}`, classification, dossierId: `d-${id}`, createdById: OWNER.id, performances: { create: { date: "2026-11-03", sortOrder: 0 } } } });
      await f.db.liveSongClip.createMany({ data: [row(id, 0), row(id, 1)] });
    }
  });

  it("RLS: 親のライブの機密に従い、クリアランスが無ければ 0 行。上の機密のライブには足せず、直せず、消せない", async () => {
    const count = (c: string) => lib.withClearance(c, (tx) => tx.liveSongClip.count());
    expect([await lib.prisma.liveSongClip.count(), await count("public"), await count("internal"), await count("confidential")]).toEqual([0, 0, 2, 4]);
    await expect(lib.withClearance("internal", (tx) => tx.liveSongClip.create({ data: { ...row("himitsu", 5), id: "x" } }))).rejects.toThrow(/row-level security/);
    const [changed, gone] = await lib.withClearance("internal", async (tx) => [
      await tx.liveSongClip.updateMany({ where: { liveId: "himitsu" }, data: { headMs: 0 } }),
      await tx.liveSongClip.deleteMany({ where: { liveId: "himitsu" } }),
    ]);
    expect([changed.count, gone.count]).toEqual([0, 0]);
  });

  it("見えるのは admin / member だけ。置き場所は渡さず、期限つきの URL だけ", async () => {
    expect(await clips.listSongClips(VIEWER as never, "live")).toEqual([]);
    expect(await clips.listSongClipPlaces(VIEWER as never)).toEqual([]);
    expect(await clips.listSongClips(MEMBER as never, "himitsu")).toEqual([]);
    const list = await clips.listSongClips(MEMBER as never, "live");
    expect(list.map((c) => [c.title, c.headSec, c.endSec, c.needsCheck])).toEqual([["曲0", 30, 230, false], ["曲1", 30, 230, true]]);
    expect(list[0]).not.toHaveProperty("key");
    expect(list[0].url).toMatch(/^https:\/\/signed\.example\.com\//);
    expect((await clips.listSongClipPlaces(MEMBER as never)).map((c) => c.liveId)).toEqual(["live", "live"]);
  });

  it("保存用の URL も admin / member だけ。見えないライブと、R2 に無い動画は断る", async () => {
    expect(await clips.songClipDownloadUrl(MEMBER as never, "live-0")).toEqual({ url: expect.stringMatching(/\?name=2026-11-03 見本 live 01 曲0\.mp4$/), fileName: "2026-11-03 見本 live 01 曲0.mp4" });
    await expect(clips.songClipDownloadUrl(VIEWER as never, "live-0")).rejects.toThrow("編集できる人");
    await expect(clips.songClipDownloadUrl(MEMBER as never, "himitsu-0")).rejects.toThrow("見つかりません");
    await expect(clips.songClipDownloadUrl(MEMBER as never, "live-1")).rejects.toThrow("見つかりません");
  });

  it("頭と終わりを直すと「要確認」が消え、前の値が記録に残る。おかしい範囲・見えないライブ・viewer は断る", async () => {
    await clips.saveSongClipRange(MEMBER as never, "live-1", { headMs: 25_000, endMs: 228_000 });
    expect((await clips.listSongClips(MEMBER as never, "live"))[1]).toMatchObject({ headSec: 25, endSec: 228, needsCheck: false });
    expect(await f.db.auditLog.findFirst({ where: { action: "live.songClip.range" } })).toMatchObject({ actorId: MEMBER.id, metadata: { before: { headMs: 30_000, endMs: 230_000 } } });
    await expect(clips.saveSongClipRange(MEMBER as never, "live-1", { headMs: 25_000, endMs: 999_000 })).rejects.toThrow("動画の外");
    await expect(clips.saveSongClipRange(MEMBER as never, "himitsu-1", { headMs: 0, endMs: 90_000 })).rejects.toThrow("見つかりません");
    await expect(clips.saveSongClipRange(VIEWER as never, "live-1", { headMs: 0, endMs: 90_000 })).rejects.toThrow("編集できる人");
  });

  it("曲を統合しても、動画は統合先の曲に付いていく", async () => {
    for (const [id, title] of [["ayamari", "きょくA"], ["tadashii", "曲A"]]) await f.db.song.create({ data: { id, title, normalizedTitle: title } });
    await f.db.liveSongClip.update({ where: { id: "live-0" }, data: { songId: "ayamari", title: "きょくA" } });
    const { mergeSongs } = await import("./songs");
    await mergeSongs(OWNER as never, "ayamari", "tadashii");
    expect((await clips.listSongClips(MEMBER as never, "live"))[0].title).toBe("曲A");
  });

  it("ライブの詳細 (記事・公開 API のもと) に、曲ごとの動画は入らない", async () => {
    const live = await lives.getLive(OWNER as never, "live");
    expect(live).not.toBeNull();
    expect(JSON.stringify(live)).not.toMatch(/live-songs|songClip|signed\.example/);
  });
});
