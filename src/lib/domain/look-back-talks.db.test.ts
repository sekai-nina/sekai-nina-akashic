/**
 * 見返す画面のトークを、本番と同じ RLS をかけた実 DB で確かめる。文は作り物。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";
import { NINA_ENTITY_ID } from "@/lib/nina";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const PUBLIC_VIEWER = { id: "viewer", role: "viewer", clearance: "public" };

describe.skipIf(!ADMIN_URL)("見返す: トーク (ローカル DB)", () => {
  let f: FitanDb;
  let talks: typeof import("./look-back-talks");
  let marks: typeof import("./reading-marks");
  let clips: typeof import("./clips");
  let progress: typeof import("./material-clip-progress");

  /** `jst` は "2026-08-01 23:59" */
  const talk = (id: string, by: string, jst: string, over: { kind?: "text" | "image" | "video" | "audio"; classification?: "internal" | "confidential"; mentionsNina?: boolean; body?: string } = {}) => {
    const { body = `${id} の文`, kind = "text", ...asset } = over;
    return f.db.asset.create({
      data: {
        id, kind, title: `${by === "ohno" ? "小花ひより" : "坂井新奈"}トーク ${jst}`, canonicalDate: new Date(`${jst.replace(" ", "T")}:00+09:00`), classification: "internal", ...asset,
        ...(kind === "text" ? { texts: { create: { textType: "message_body", content: body, normalizedContent: body } } } : {}),
        sourceRecords: { create: { sourceKind: "other", publisher: "Talk (Sony Music)", title: "t" } },
        entities: { create: { entityId: by, roleLabel: "author" } },
      },
    });
  };

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_look_back_talks");
    [talks, marks, clips, progress] = await Promise.all([import("./look-back-talks"), import("./reading-marks"), import("./clips"), import("./material-clip-progress")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));
  beforeEach(async () => {
    await f.reset();
    await f.db.$executeRaw`TRUNCATE "DataSource", "ClipViewpoint", "MaterialClipStatus" CASCADE`;
    await f.db.user.create({ data: { id: "viewer", email: "viewer@example.com", name: "viewer", passwordHash: "", role: "viewer", clearance: "public" } });
    await f.db.entity.createMany({ data: [{ id: NINA_ENTITY_ID, canonicalName: "坂井新奈" }, { id: "ohno", canonicalName: "小花ひより" }].map((e) => ({ ...e, type: "person" as const, normalizedName: e.canonicalName })) });
    await f.db.dataSource.create({ data: { key: "talk", name: "トーク", kind: "talk", itemRule: "talk_date", publisherPattern: "Talk (Sony Music)%", classification: "internal" } });
    await f.db.clipViewpoint.createMany({ data: [{ id: "material", name: "記事の素材" }, { id: "meigen", name: "名言" }] });
    await talk("t1", NINA_ENTITY_ID, "2026-08-01 00:05");
    await talk("t2", NINA_ENTITY_ID, "2026-08-01 23:59", { kind: "audio" });
    await talk("t3", NINA_ENTITY_ID, "2026-08-31 23:59");
    await talk("t4", NINA_ENTITY_ID, "2026-09-01 00:00", { kind: "image" });
    await talk("secret", NINA_ENTITY_ID, "2026-08-02 10:00", { classification: "confidential" });
    await talk("o1", "ohno", "2026-08-01 12:00", { mentionsNina: true });
    await talk("o2", "ohno", "2026-08-03 12:00");
    // 同じ日の、トークでない素材は数えない
    await f.db.asset.create({ data: { id: "blog", kind: "text", title: "ブログ", canonicalDate: new Date("2026-08-01T03:00:00Z"), classification: "internal", entities: { create: { entityId: NINA_ENTITY_ID, roleLabel: "author" } }, sourceRecords: { create: { sourceKind: "url", publisher: "公式ブログ", title: "b" } } } });
  });

  it("日の数は JST で分け、見えないもの・トークでないものを数えない", async () => {
    expect(await talks.listTalkDays(MEMBER, "nina")).toMatchObject([
      { day: "2026-08-01", text: 1, image: 0, video: 0, audio: 1, clips: 0, readAt: null, seenAt: null },
      { day: "2026-08-31", text: 1 },
      { day: "2026-09-01", image: 1 },
    ]);
    expect((await talks.listTalkDays(OWNER, "nina")).map((d) => d.day)).toContain("2026-08-02");
    expect((await talks.listTalkDays(MEMBER, "ohno")).map((d) => d.day)).toEqual(["2026-08-01", "2026-08-03"]);
    expect((await talks.listTalkDays(MEMBER, "mention")).map((d) => d.day)).toEqual(["2026-08-01"]);
    expect(await talks.listTalkWriters("internal")).toEqual([{ id: "ohno", name: "小花ひより" }]);
  });

  it("1 か月分は時刻の順で、新奈の話が出るほかのメンバーのトークが挟まる", async () => {
    const month = await talks.getTalkMonth(MEMBER, "nina", "2026-08");
    expect(month.map((m) => [m.id, m.day, m.time, m.at, m.by, m.mention])).toEqual([
      ["t1", "2026-08-01", "0:05", 301, "", false],
      ["o1", "2026-08-01", "12:00", 43201, "小花ひより", true],
      ["t2", "2026-08-01", "23:59", 86341, "", false],
      ["t3", "2026-08-31", "23:59", 86341, "", false],
    ]);
    expect((await talks.getTalkMonth(MEMBER, "ohno", "2026-08")).map((m) => [m.id, m.by, m.mention])).toEqual([["o1", "", false], ["o2", "", false]]);
    expect((await talks.getTalkMonth(MEMBER, "mention", "2026-08")).map((m) => [m.id, m.by])).toEqual([["o1", "小花ひより"]]);
    expect((await talks.getTalkMonth(MEMBER, "nina", "2026-09")).map((m) => m.id)).toEqual(["t4"]);
  });

  it("機密が足りない人には、日も中身も人の名前も出ない", async () => {
    expect(await talks.listTalkDays(PUBLIC_VIEWER, "nina")).toEqual([]);
    expect(await talks.getTalkMonth(PUBLIC_VIEWER, "nina", "2026-08")).toEqual([]);
    expect(await talks.listTalkWriters("public")).toEqual([]);
    expect((await talks.getTalkMonth(MEMBER, "nina", "2026-08")).some((m) => m.id === "secret")).toBe(false);
    expect(await talks.freshTalkMedia(PUBLIC_VIEWER, "t2")).toBeNull();
  });

  it("読んだ記録は、人 × 日ごとに本人だけ。トークの無い日・見えない日には付かない", async () => {
    const save = (user: typeof MEMBER, itemKey: string, read = true) => marks.saveReadingMark(user, { shelf: "talk", itemKey, read, position: read ? 0 : 43201, via: "" });
    expect(await save(MEMBER, "nina:2026-08-01")).toBe(true);
    expect(await save(MEMBER, "nina:2026-08-31", false)).toBe(true);
    expect(await save(MEMBER, "ohno:2026-08-03")).toBe(true);
    for (const key of ["nina:2026-08-02", "nina:2026-08-05", "mention:2026-08-31", "nobody:2026-08-01", "2026-08-01", "nina:2026-02-30"]) expect(await save(MEMBER, key)).toBe(false);
    expect(await save(PUBLIC_VIEWER as typeof MEMBER, "nina:2026-08-01")).toBe(false);
    const mine = await talks.listTalkDays(MEMBER, "nina");
    expect(mine.map((d) => [d.day, !!d.readAt, d.position])).toEqual([["2026-08-01", true, 0], ["2026-08-31", false, 43201], ["2026-09-01", false, 0]]);
    expect((await talks.listTalkDays(OWNER, "nina")).every((d) => !d.seenAt)).toBe(true);
    expect((await talks.listTalkDays(MEMBER, "ohno")).map((d) => !!d.readAt)).toEqual([false, true]);
    expect(await marks.lastMark(MEMBER, "blog")).toBeNull();
    expect((await marks.lastMark(MEMBER, "talk"))?.itemKey).toBe("ohno:2026-08-03");
  });

  it("まとめたクリップは 1 つ。日のクリップの数と、メモと件数が出る", async () => {
    const { ids } = await clips.createMessageClip(MEMBER, { assetIds: ["t1", "o1"], note: "お弁当の話" });
    const month = await talks.getTalkMonth(MEMBER, "nina", "2026-08");
    const of = (id: string) => month.find((m) => m.id === id)!.clips;
    expect(of("t1")).toEqual([{ id: expect.any(String), size: 2, note: "お弁当の話", start: null, end: null }]);
    expect(of("o1")).toEqual(of("t1"));
    expect(of("t3")).toEqual([]);
    expect((await talks.listTalkDays(MEMBER, "nina"))[0]).toMatchObject({ clips: 1, clippedAt: expect.any(String) });
    await clips.deleteClips(MEMBER, ids);
    expect((await talks.listTalkDays(MEMBER, "nina"))[0].clips).toBe(0);
  });

  it("「クリップし切った」は今までと同じ 1 日ごとの印", async () => {
    await progress.setMaterialClipProgress(MEMBER, "talk", "2026-08-01", { done: true });
    await progress.setMaterialClipProgress(MEMBER, "talk", "2026-08-31", { done: true }, "meigen");
    const done = (await talks.listTalkDays(OWNER, "nina")).filter((d) => Object.keys(d.done).length).map((d) => [d.day, Object.keys(d.done)]);
    expect(done).toEqual([["2026-08-01", ["material"]], ["2026-08-31", ["meigen"]]]);
    expect(await f.db.materialClipStatus.count()).toBe(1);
  });
});
