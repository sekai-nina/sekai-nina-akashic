/**
 * 見返す画面の読んだ記録・観点の印・ブログの一覧を、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN2, MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";
import { NINA_ENTITY_ID } from "@/lib/nina";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const PUBLIC_VIEWER = { id: "viewer", role: "viewer", clearance: "public" };

describe.skipIf(!ADMIN_URL)("見返す (ローカル DB)", () => {
  let f: FitanDb;
  let lib: typeof import("@/lib/db");
  let marks: typeof import("./reading-marks");
  let viewpoints: typeof import("./clip-viewpoints");
  let progress: typeof import("./material-clip-progress");
  let blogs: typeof import("./look-back-blogs");
  let table: typeof import("./look-back-progress");

  const blog = async (id: string, by: string, over: { classification?: "internal" | "confidential"; mentionsNina?: boolean; content?: string } = {}) => {
    const { content = `${id} の本文です。\n二行目です。`, ...asset } = over;
    await f.db.asset.create({
      data: {
        id, kind: "text", title: `題 ${id}`, canonicalDate: new Date("2026-11-01T03:00:00Z"), classification: "internal", ...asset,
        texts: { create: { textType: "body", content, normalizedContent: content } },
        sourceRecords: { create: { sourceKind: "url", url: `https://example.com/diary/detail/${id}`, publisher: "日向坂46公式ブログ", title: id, publishedAt: new Date("2026-11-01T16:00:00Z") } },
        entities: { create: { entityId: by, roleLabel: "author" } },
      },
    });
  };

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_look_back");
    [lib, marks, viewpoints, progress, blogs, table] = await Promise.all([
      import("@/lib/db"), import("./reading-marks"), import("./clip-viewpoints"), import("./material-clip-progress"), import("./look-back-blogs"), import("./look-back-progress"),
    ]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));
  beforeEach(async () => {
    await f.reset();
    await f.db.$executeRaw`TRUNCATE "DataSource", "ClipViewpoint", "MaterialClipStatus" CASCADE`;
    await f.db.user.create({ data: { id: "viewer", email: "viewer@example.com", name: "viewer", passwordHash: "", role: "viewer", clearance: "public" } });
    await f.db.entity.createMany({ data: [{ id: NINA_ENTITY_ID, canonicalName: "坂井新奈" }, { id: "ohno", canonicalName: "見本メンバー" }].map((e) => ({ ...e, type: "person" as const, normalizedName: e.canonicalName })) });
    await f.db.dataSource.create({ data: { key: "blog", name: "ブログ", kind: "blog", itemRule: "blog_url", publisherPattern: "日向坂46公式ブログ%", classification: "internal" } });
    await f.db.clipViewpoint.createMany({ data: [{ id: "material", name: "記事の素材" }, { id: "meigen", name: "名言" }] });
    await blog("b1", NINA_ENTITY_ID);
    await blog("b2", NINA_ENTITY_ID);
    await blog("secret", NINA_ENTITY_ID, { classification: "confidential" });
    await blog("o1", "ohno", { mentionsNina: true, content: "新奈とごはんに行きました。" });
    await blog("o2", "ohno");
  });

  it("読んだ記録は本人だけに見え、ほかの人の行は書けない・消せない", async () => {
    expect(await marks.saveReadingMark(MEMBER, { shelf: "blog", itemKey: "b1", read: false, position: 12, via: "state=unread" })).toBe(true);
    const mine = (await blogs.listBlogRows(MEMBER, "nina")).find((r) => r.id === "b1")!;
    expect(mine).toMatchObject({ position: 12, readAt: null });
    // 管理者にも見えない
    expect((await blogs.listBlogRows(OWNER, "nina")).find((r) => r.id === "b1")).toMatchObject({ position: 0, readAt: null });
    expect(await marks.lastMark(OWNER, "blog")).toBeNull();
    expect(await lib.withSession(OWNER, (tx) => tx.readingMark.deleteMany({}))).toEqual({ count: 0 });
    await expect(lib.withSession(OWNER, (tx) => tx.readingMark.create({ data: { userId: MEMBER.id, shelf: "blog", itemKey: "b2" } }))).rejects.toThrow(/row-level security/);
    // 本人を名乗らない経路 (withClearance) では 0 行
    expect(await lib.withClearance("restricted", (tx) => tx.readingMark.count())).toBe(0);
  });

  it("終わりまで読むと日時が付いて位置は 0。途中で離れても、前に読んだ日時は消えない", async () => {
    await marks.saveReadingMark(MEMBER, { shelf: "blog", itemKey: "b1", read: true, position: 99, via: "" });
    await marks.saveReadingMark(MEMBER, { shelf: "blog", itemKey: "b1", read: false, position: 5, via: "order=new" });
    const row = await f.db.readingMark.findFirstOrThrow({ where: { userId: MEMBER.id } });
    expect(row).toMatchObject({ position: 5, via: "order=new" });
    expect(row.lastReadAt).not.toBeNull();
    expect(await f.db.readingMark.count()).toBe(1);
    expect(await marks.lastMark(MEMBER, "blog")).toMatchObject({ itemKey: "b1", position: 5 });
  });

  it("見えない・無い素材には記録しない。一覧にも本文にも出ない", async () => {
    for (const itemKey of ["secret", "nothing"]) expect(await marks.saveReadingMark(MEMBER, { shelf: "blog", itemKey, read: true, position: 0, via: "" })).toBe(false);
    expect((await blogs.listBlogRows(MEMBER, "nina")).map((r) => r.id).sort()).toEqual(["b1", "b2"]);
    expect((await blogs.listBlogRows(OWNER, "nina")).map((r) => r.id).sort()).toEqual(["b1", "b2", "secret"]);
    expect(await blogs.listBlogRows(PUBLIC_VIEWER, "nina")).toEqual([]);
    expect(await blogs.getBlogBody(MEMBER, "secret")).toBeNull();
    expect(await blogs.listBlogWriters("internal")).toEqual({ nina: 2, mention: 1, members: [{ id: "ohno", name: "見本メンバー", count: 2 }] });
  });

  it("新奈の話が出るブログと、メンバーごとのブログ", async () => {
    expect(await blogs.listBlogRows(MEMBER, "mention")).toMatchObject([{ id: "o1", by: "見本メンバー", date: "2026-11-02" }]);
    expect((await blogs.listBlogRows(MEMBER, "ohno")).map((r) => r.id).sort()).toEqual(["o1", "o2"]);
    expect(await blogs.getBlogBody(MEMBER, "o1")).toMatchObject({ own: false, terms: ["坂井新奈"], by: "見本メンバー" });
    expect(await blogs.getBlogBody(MEMBER, "b1")).toMatchObject({ own: true, terms: [] });
  });

  it("観点の印は観点ごと。ほかの観点にも、今までの「クリップし切った」にも混ざらない", async () => {
    await progress.setMaterialClipProgress(MEMBER, "blog", "asset:b1", true, "meigen");
    const done = async (id: string) => Object.keys((await blogs.listBlogRows(OWNER, "nina")).find((r) => r.id === id)!.done);
    expect(await done("b1")).toEqual(["meigen"]);
    expect(await done("b2")).toEqual([]);
    expect(await f.db.materialClipStatus.count()).toBe(0);
    // 「記事の素材」は今までの表に入り、進捗の数にそのまま出る
    await progress.setMaterialClipProgress(MEMBER, "blog", "asset:b1", true);
    expect((await done("b1")).sort()).toEqual(["material", "meigen"]);
    expect(await f.db.clipViewpointMark.count()).toBe(1);
    expect((await table.listProgress(MEMBER, 0)).find((r) => r.key === "blog")?.done.material).toBe(1);
    // 押し直すと外れる。2 回付けても 1 行
    await progress.setMaterialClipProgress(OWNER, "blog", "asset:b1", true, "meigen");
    expect(await f.db.clipViewpointMark.count()).toBe(1);
    await progress.setMaterialClipProgress(OWNER, "blog", "asset:b1", false, "meigen");
    expect(await done("b1")).toEqual(["material"]);
    expect((await progress.findMaterialClipProgressForAsset("b1", "internal"))[0]).toMatchObject({ itemKey: "asset:b1", done: { material: expect.any(String) } });
  });

  it("印は素材の機密を引き継ぎ、見えない人には出ない・付けられない", async () => {
    await progress.setMaterialClipProgress(OWNER, "blog", "asset:secret", true, "meigen");
    expect(await f.db.clipViewpointMark.findFirstOrThrow()).toMatchObject({ classification: "confidential", markedById: OWNER.id });
    expect(await lib.withClearance("internal", (tx) => tx.clipViewpointMark.count())).toBe(0);
    await expect(progress.setMaterialClipProgress(MEMBER, "blog", "asset:secret", true, "meigen")).rejects.toThrow("素材が見つかりません");
    expect(await lib.withClearance("public", (tx) => tx.clipViewpoint.count())).toBe(0);
    expect(await lib.prisma.clipViewpointMark.count()).toBe(0);
  });

  it("観点を足す・名前を直す・使わなくする。印は残り、使わない観点には付けられない", async () => {
    const jiten = await viewpoints.createViewpoint(OWNER, "  辞典の  言葉 ");
    expect(jiten).toMatchObject({ name: "辞典の 言葉", archived: false });
    expect((await viewpoints.listViewpoints("internal")).map((v) => v.name)).toEqual(["記事の素材", "名言", "辞典の 言葉"]);
    await expect(viewpoints.createViewpoint(OWNER, "名言")).rejects.toThrow("同じ名前");
    await expect(viewpoints.createViewpoint(OWNER, " ")).rejects.toThrow("名前を入れて");
    await expect(viewpoints.updateViewpoint(ADMIN2, jiten.id, { name: "名言" })).rejects.toThrow("同じ名前");
    await viewpoints.updateViewpoint(ADMIN2, jiten.id, { name: "辞典の言葉" });

    await progress.setMaterialClipProgress(MEMBER, "blog", "asset:b1", true, jiten.id);
    await viewpoints.updateViewpoint(OWNER, jiten.id, { archived: true });
    await expect(progress.setMaterialClipProgress(MEMBER, "blog", "asset:b2", true, jiten.id)).rejects.toThrow("この観点は使えません");
    await expect(progress.setMaterialClipProgress(MEMBER, "blog", "asset:b2", true, "nothing")).rejects.toThrow("この観点は使えません");
    expect(await f.db.clipViewpointMark.count()).toBe(1);
    await viewpoints.updateViewpoint(OWNER, jiten.id, { archived: false });
    expect((await viewpoints.listViewpoints("internal")).find((v) => v.id === jiten.id)).toEqual({ id: jiten.id, name: "辞典の言葉", archived: false });
  });
});
