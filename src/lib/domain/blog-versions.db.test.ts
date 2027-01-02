/**
 * 公開後に変わったブログの版を、本番と同じ RLS をかけた実 DB で確かめる。文も写真も作り物。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, type FitanDb } from "@/test/fitan-db";
import { NINA_ENTITY_ID } from "@/lib/nina";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const BLOG = "https://example.com/diary/detail/1";
const official = (assetId: string, updatedAt?: string) => ({ assetId, url: `https://example.com/${assetId}.jpg`, etag: `etag-${assetId}`, ...(updatedAt ? { updatedAt } : {}) });
const at = (time: string) => new Date(`2026-11-01T${time}:00+09:00`);

describe.skipIf(!ADMIN_URL)("公開後に変わったブログ (ローカル DB)", () => {
  let f: FitanDb;
  let versions: typeof import("./blog-versions");
  let blogs: typeof import("./look-back-blogs");
  let texts: typeof import("./text-revisions");

  const image = (id: string, classification: "internal" | "confidential" = "internal") =>
    f.db.asset.create({ data: { id, kind: "image", title: id, classification, thumbnailUrl: `/${id}.svg`, fileSize: 100, sha256: `sha-${id}` } });
  const blog = async (id: string, url: string, content: string, images: string[]) => {
    await f.db.asset.create({
      data: {
        id, kind: "text", title: id, classification: "internal", canonicalDate: at("19:49"),
        texts: { create: { textType: "body", content, normalizedContent: content, createdAt: at("19:50") } },
        sourceRecords: { create: { sourceKind: "url", url, title: id, publishedAt: at("19:49"), metadata: { keep: 1 } } },
        entities: { create: { entityId: NINA_ENTITY_ID, roleLabel: "author" } },
      },
    });
    await f.db.assetRelation.createMany({ data: images.map((targetId, sortOrder) => ({ sourceId: id, targetId, relationType: "parent_child" as const, sortOrder })) });
  };
  const relations = async (sourceId = "b") => (await f.db.assetRelation.findMany({ where: { sourceId }, orderBy: { sortOrder: "asc" } })).map((r) => ({ id: r.targetId, sort: r.sortOrder, ...(r.metadata as import("./blog-versions").BlogImageMark) }));
  const replaced = async (...ids: string[]) => Object.fromEntries(await versions.findReplacedPhotos(ids, "internal"));

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_blog_versions");
    [versions, blogs, texts] = await Promise.all([import("./blog-versions"), import("./look-back-blogs"), import("./text-revisions")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));
  beforeEach(async () => {
    await f.reset();
    await f.db.entity.create({ data: { id: NINA_ENTITY_ID, type: "person", canonicalName: "坂井新奈", normalizedName: "坂井新奈" } });
    for (const id of ["p1", "p2", "n1", "n2"]) await image(id);
    await image("hidden", "confidential");
    await blog("b", BLOG, "はじめの文です。\n{{IMG:p1}}\nさいごの文です。\n{{IMG:p2}}", ["p1", "p2"]);
  });

  it("差し替えると、前の写真と本文は残り、関係に印が付き、読む画面に今と前が出る", async () => {
    const content = "はじめの文です。\n{{IMG:n1}}\nさいごの文です。\n{{IMG:p2}}";
    const input = { assetId: "b", content, fetchedAt: at("21:00"), images: [official("n1", at("20:47").toISOString()), official("p2")] };
    expect(await versions.addBlogVersion(input, "internal")).toMatchObject({ status: "revised", version: 2, relations: { created: 1, updated: 2 } });
    expect(await relations()).toEqual([
      { id: "n1", sort: 0, official: { url: "https://example.com/n1.jpg", etag: "etag-n1", updatedAt: at("20:47").toISOString() } },
      { id: "p2", sort: 1, official: { url: "https://example.com/p2.jpg", etag: "etag-p2" } },
      { id: "p1", sort: 2, removed: { at: at("21:00").toISOString(), replacedBy: ["n1"] } },
    ]);
    // 同じものをもう一度送っても、何も書かない
    expect(await versions.addBlogVersion(input, "internal")).toMatchObject({ status: "unchanged", version: 2, relations: { created: 0, updated: 0 } });
    expect(await f.db.assetTextRevision.count()).toBe(2);

    const body = (await blogs.getBlogBody(MEMBER, "b"))!;
    expect(body.content).toBe(content);
    expect(body.images).toMatchObject({ p1: "/p1.svg", n1: "/n1.svg", p2: "/p2.svg" });
    expect(body.changes).toMatchObject({ photos: 1, text: false, first: { images: 2, atPublish: true }, swaps: [{ now: { ids: ["n1"], officialAt: at("20:47").toISOString() }, past: [{ ids: ["p1"], first: true }] }] });
    expect(await replaced("p1", "p2", "n1")).toEqual({ p1: "n1" });
  });

  it("2 回替わったら、初めの写真も今の写真を指す。戻った写真からは印が外れる", async () => {
    const send = (id: string, time: string) => versions.addBlogVersion({ assetId: "b", content: `文。{{IMG:${id}}}{{IMG:p2}}`, fetchedAt: at(time), images: [official(id), official("p2")] }, "internal");
    await send("n1", "21:00");
    await send("n2", "22:00");
    expect(await replaced("p1", "n1", "n2")).toEqual({ p1: "n2", n1: "n2" });
    await send("p1", "23:00");
    expect(await replaced("p1", "n1", "n2")).toEqual({ n1: "p1", n2: "p1" });
    expect((await relations()).map((r) => r.id)).toEqual(["p1", "p2", "n2", "n1"]);
  });

  it("差し替えた写真が一度消えて戻っても、前の写真は今の写真を指す", async () => {
    const send = (ids: string[], time: string) => versions.addBlogVersion({ assetId: "b", content: `文。${ids.map((id) => `{{IMG:${id}}}`).join("")}`, fetchedAt: at(time), images: ids.map((id) => official(id)) }, "internal");
    await send(["n1", "p2"], "21:00");
    await send(["p2"], "22:00");
    expect(await replaced("p1")).toEqual({});
    await send(["n1", "p2"], "23:00");
    expect(await replaced("p1", "n1")).toEqual({ p1: "n1" });
  });

  it("本文だけ先に保存されていても、送り直せば写真の印とクリップの範囲が付く。古い取得では上書きしない", async () => {
    const content = "書き足したはじめの文です。\n{{IMG:n1}}\nさいごの文です。\n{{IMG:p2}}";
    await f.db.dossier.create({ data: { id: "d", title: "見本", ownerId: MEMBER.id } });
    await texts.addTextRevision({ assetId: "b", textType: "body", content, fetchedAt: at("21:00") }, "internal");
    await f.db.dossierItem.create({ data: { id: "i1", dossierId: "d", kind: "asset_ref", assetId: "b", excerpt: "さいごの文です。", excerptType: "body", excerptStart: 0, excerptEnd: 8 } });
    const input = { assetId: "b", content, fetchedAt: at("21:05"), images: [official("n1"), official("p2")] };
    expect(await versions.addBlogVersion(input, "internal")).toMatchObject({ status: "unchanged", version: 2, relations: { created: 1, updated: 2 }, excerpts: { relocated: 1 } });
    expect(await replaced("p1")).toEqual({ p1: "n1" });
    expect(await versions.addBlogVersion(input, "internal")).toMatchObject({ relations: { created: 0, updated: 0 }, excerpts: { relocated: 0 } });
    await expect(versions.addBlogVersion({ assetId: "b", content: "古い文。{{IMG:p1}}", fetchedAt: at("20:55"), images: [official("p1")] }, "internal")).rejects.toThrow(/新しい版/);
    expect((await blogs.getBlogBody(MEMBER, "b"))!.content).toBe(content);
  });

  it("消えただけの写真・別のブログで今も出ている写真には「前の写真」を付けない", async () => {
    await versions.addBlogVersion({ assetId: "b", content: "はじめの文です。\n{{IMG:p1}}", fetchedAt: at("21:00"), images: [official("p1")] }, "internal");
    expect((await relations())[1]).toMatchObject({ id: "p2", removed: { replacedBy: [] } });
    expect((await blogs.getBlogBody(MEMBER, "b"))!.changes).toMatchObject({ events: [{ removed: ["p2"] }], swaps: [] });
    expect(await replaced("p2")).toEqual({});
    await versions.addBlogVersion({ assetId: "b", content: "はじめの文です。\n{{IMG:n1}}", fetchedAt: at("22:00"), images: [official("n1")] }, "internal");
    expect(await replaced("p1")).toEqual({ p1: "n1" });
    await blog("b2", "https://example.com/diary/detail/2", "{{IMG:p1}}", ["p1"]);
    expect(await replaced("p1")).toEqual({});
  });

  it("クリップは消えず、番号も変わらず、範囲だけ新しい本文に合う", async () => {
    await f.db.dossier.create({ data: { id: "d", title: "見本", ownerId: MEMBER.id } });
    const start = "はじめの文です。\n{{IMG:p1}}\n".length;
    await f.db.dossierItem.createMany({ data: [
      { id: "i1", dossierId: "d", kind: "asset_ref", assetId: "b", excerpt: "さいごの文です。", excerptType: "body", excerptStart: start, excerptEnd: start + 8 },
      { id: "i2", dossierId: "d", kind: "asset_ref", assetId: "p1" },
    ] });
    const content = "書き足したはじめの文です。\n{{IMG:n1}}\nさいごの文です。\n{{IMG:p2}}";
    expect(await versions.addBlogVersion({ assetId: "b", content, fetchedAt: at("21:00"), images: [official("n1"), official("p2")] }, "internal")).toMatchObject({ excerpts: { relocated: 1, unlocated: 0 } });
    const [text, photo] = await f.db.dossierItem.findMany({ orderBy: { id: "asc" } });
    expect(content.slice(text.excerptStart!, text.excerptEnd!)).toBe("さいごの文です。");
    expect(photo).toMatchObject({ id: "i2", assetId: "p1" });
  });

  it("写真が足りない・見えない写真・ブログでないものは断り、途中まで書かない", async () => {
    const send = (over: object) => versions.addBlogVersion({ assetId: "b", content: "文。{{IMG:n1}}", fetchedAt: at("21:00"), images: [official("n1")], ...over }, "internal");
    await expect(send({ images: [] })).rejects.toThrow(/過不足/);
    await expect(send({ content: "文。{{IMG:hidden}}", images: [official("hidden")] })).rejects.toThrow(/登録されていない/);
    expect(await send({ assetId: "p1" })).toBeNull();
    expect(await versions.addBlogVersion({ assetId: "b", content: "文。{{IMG:n1}}", fetchedAt: at("21:00"), images: [official("n1")] }, "public")).toBeNull();
    expect(await f.db.assetTextRevision.count()).toBe(0);
    expect((await relations()).map((r) => r.id)).toEqual(["p1", "p2"]);
  });

  it("ブログごと消えた日時は出典に残し、戻ったら外す。ほかの値は変えない", async () => {
    expect(await versions.setBlogGone("b", at("21:00"), "internal")).toEqual({ updated: 1 });
    expect(await versions.setBlogGone("b", at("22:00"), "internal")).toEqual({ updated: 0 });
    expect((await blogs.getBlogBody(MEMBER, "b"))!.goneAt).toBe(at("21:00").toISOString());
    expect(await versions.setBlogGone("b", null, "internal")).toEqual({ updated: 1 });
    expect((await f.db.sourceRecord.findFirstOrThrow({ where: { assetId: "b" } })).metadata).toEqual({ keep: 1 });
  });

  it("照会は、写真の大きさとハッシュも返す (本文には付けない)", async () => {
    await f.db.sourceRecord.create({ data: { assetId: "p1", sourceKind: "url", url: BLOG, title: "" } });
    const found = (await texts.lookupSourceAssets({ urls: [BLOG], talkMessageIds: [] }, "internal")).urls[BLOG];
    expect(found.find((a) => a.id === "p1")).toMatchObject({ fileSize: 100, sha256: "sha-p1" });
    expect(found.find((a) => a.id === "b")).not.toHaveProperty("sha256");
  });
});
