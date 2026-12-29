/**
 * 手本の一覧 (id と版の印) と、違う顔だけの取り直しを、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { NextResponse } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openFitanDb, type FitanDb } from "@/test/fitan-db";

const auth = vi.hoisted(() => ({ clearance: "internal", denied: false }));
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/api-auth", () => ({
  requireApiAuth: async () => (auth.denied ? NextResponse.json({}, { status: 403 }) : { id: "worker", clearance: auth.clearance }),
}));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;

describe.skipIf(!ADMIN_URL)("顔の手本の一覧 (ローカル DB)", () => {
  let f: FitanDb;
  let GET: typeof import("@/app/api/v1/faces/references/route").GET;

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_face_refs");
    ({ GET } = await import("@/app/api/v1/faces/references/route"));
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  beforeEach(async () => {
    Object.assign(auth, { clearance: "internal", denied: false });
    await f.reset();
    await f.db.entity.createMany({ data: ["m1", "m2"].map((id) => ({ id, type: "person" as const, canonicalName: id, normalizedName: id })) });
    for (const [id, classification] of [["open", "internal"], ["closed", "confidential"]] as const) {
      await f.db.asset.create({ data: { id, kind: "image", title: id, classification } });
    }
    const face = { modelVersion: "buffalo_l@3", x1: 0, y1: 0, x2: 1, y2: 1, detScore: 0.9, embedding: Buffer.alloc(2048, 1) };
    await f.db.faceDetection.createMany({
      data: [
        { id: "f1", assetId: "open", status: "confirmed", predictedEntityId: "m1", confirmedEntityId: "m1", ...face },
        { id: "f2", assetId: "open", status: "rejected", predictedEntityId: "m1", ...face },
        { id: "f3", assetId: "open", status: "rejected", predictedEntityId: "m1", confirmedEntityId: "m2", ...face },
        { id: "f4", assetId: "open", status: "confirmed", predictedEntityId: "m1", ...face }, // メンバー以外
        { id: "f5", assetId: "open", status: "auto", predictedEntityId: "m1", ...face },
        { id: "f6", assetId: "closed", status: "confirmed", predictedEntityId: "m1", confirmedEntityId: "m1", ...face },
      ],
    });
  });

  const get = async (query: string) => {
    const res = await GET(new Request(`https://example.test/api/v1/faces/references?${query}`));
    return { status: res.status, body: await res.json() };
  };
  const manifest = async () => Object.fromEntries((await get("manifest=1")).body.manifest) as Record<string, string>;

  it("一覧は全件と同じ顔・同じ印で、特徴量を含まない。見えない顔は出ない", async () => {
    const full = (await get("")).body;
    expect(full.items.map((i: { id: string }) => i.id)).toEqual(["f1", "f2", "f3"]);
    expect(full.items.every((i: { embedding: string }) => i.embedding.length > 2000)).toBe(true);
    const list = await get("manifest=1");
    expect(list.body).toEqual({ manifest: full.items.map((i: { id: string; rev: string }) => [i.id, i.rev]), next: null });
    expect(await manifest()).toEqual(await manifest());
    auth.clearance = "confidential";
    expect(Object.keys(await manifest())).toEqual(["f1", "f2", "f3", "f6"]);
  });

  it("差分に出ない変化も一覧に出る: 消えた・見えなくなった・見えるようになった・メンバーが消えた", async () => {
    const before = await manifest();
    const stamp = async () => (await f.db.faceDetection.findUniqueOrThrow({ where: { id: "f3" } })).updatedAt;
    const updatedAt = await stamp();
    await f.db.asset.update({ where: { id: "closed" }, data: { classification: "internal" } });
    await f.db.entity.delete({ where: { id: "m2" } }); // f3 は「m1 ではない」手本に変わる
    await f.db.faceDetection.delete({ where: { id: "f2" } });
    const after = await manifest();
    expect(Object.keys(after)).toEqual(["f1", "f3", "f6"]);
    expect(after.f1).toBe(before.f1);
    expect(after.f3).not.toBe(before.f3);
    expect(await stamp()).toEqual(updatedAt);

    await f.db.asset.update({ where: { id: "open" }, data: { classification: "confidential" } });
    expect(Object.keys(await manifest())).toEqual(["f6"]);
  });

  it("特徴量を差し替えると、その顔の印だけが変わる", async () => {
    const before = await manifest();
    await new Promise((r) => setTimeout(r, 5));
    await f.db.faceDetection.update({ where: { id: "f1" }, data: { embedding: Buffer.alloc(2048, 2) } });
    const after = await manifest();
    expect(after.f1).not.toBe(before.f1);
    expect([after.f2, after.f3]).toEqual([before.f2, before.f3]);
  });

  it("id を指定すると、その手本だけを返す。見えない顔・手本でない顔は返さない", async () => {
    const { body } = await get("ids=f1,f4,f5,f6,nai,f1");
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(["f1"]);
    expect(body.items[0].rev).toBe((await manifest()).f1);
    expect(body.next).toBeNull();
  });

  it("続きを取れる。形の違う指定は 400、鍵が無ければ 403", async () => {
    expect((await get("manifest=1&limit=2")).body).toMatchObject({ manifest: [["f1", expect.any(String)], ["f2", expect.any(String)]], next: "f2" });
    expect((await get("manifest=1&limit=2&after=f2")).body.next).toBeNull();
    const many = Array.from({ length: 201 }, (_, i) => `x${i}`).join(",");
    for (const q of ["ids=", `ids=${many}`, "manifest=1&limit=20001", "limit=1001"]) expect((await get(q)).status).toBe(400);
    auth.denied = true;
    expect((await get("manifest=1")).status).toBe(403);
  });
});
