/**
 * 手元の絵をスケッチにする口を、本番と同じ RLS をかけた実 DB で確かめる (R2 だけ偽物)。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";
import { isUploadedSketchKey } from "./sketch-refs";

const r2 = vi.hoisted(() => ({ files: new Map<string, string>() }));
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/r2", () => ({
  isR2Configured: () => true,
  getR2PublicUrl: (key: string) => `https://r2.example.com/${key}`,
  uploadToR2: async (key: string, _body: Buffer, type: string) => void r2.files.set(key, type),
  deleteFromR2: async (key: string) => void r2.files.delete(key),
}));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;

describe.skipIf(!ADMIN_URL)("手元の絵をスケッチにする (ローカル DB)", () => {
  let f: FitanDb;
  let routes: typeof import("./sketch-ref-routes");
  let stores: Record<"meetgreet" | "live", import("@/lib/domain/sketch").SketchStore>;

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_sketch_upload");
    routes = await import("./sketch-ref-routes");
    stores = {
      meetgreet: (await import("@/lib/domain/meetgreet-sketch")).meetGreetSketchStore,
      live: (await import("@/lib/domain/live-sketch")).liveSketchStore,
    };
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  beforeEach(async () => {
    await f.reset();
    r2.files.clear();
    for (const id of ["kai", "live"]) {
      await f.db.dossier.create({ data: { id: `d-${id}`, title: id, ownerId: OWNER.id, classification: "internal" } });
    }
    await f.db.meetGreet.create({ data: { id: "kai", date: "2026-11-01", format: "real", label: "見本", dossierId: "d-kai", createdById: OWNER.id, sketchCandidates: ["meetgreet/kai/sketch/1-0.png"] } });
    await f.db.live.create({ data: { id: "live", name: "見本のライブ", dossierId: "d-live", createdById: OWNER.id } });
  });

  async function send(kind: "meetgreet" | "live", id: string, content?: Blob, classification = "internal") {
    const body = new FormData();
    const png = await sharp({ create: { width: 191, height: 100, channels: 3, background: "#4060a0" } }).png().toBuffer();
    body.set("file", content ?? new Blob([new Uint8Array(png)], { type: "image/png" }), "fuku.png");
    const request = new Request("http://localhost/", { method: "POST", body });
    const res = await routes.uploadOwnSketch(request, stores[kind], MEMBER as never, { id, classification });
    return { status: res.status, json: (await res.json()) as { key: string; selected: boolean; error?: string } };
  }
  const row = (kind: "meetgreet" | "live", id: string) => {
    const args = { where: { id }, select: { sketchKey: true, sketchCandidates: true } } as const;
    return kind === "meetgreet" ? f.db.meetGreet.findUniqueOrThrow(args) : f.db.live.findUniqueOrThrow(args);
  };

  it("確定がまだなら、AI の候補を残したまま足して、そのまま確定する", async () => {
    const { status, json } = await send("meetgreet", "kai");
    expect([status, json.selected, isUploadedSketchKey(json.key)]).toEqual([200, true, true]);
    expect(await row("meetgreet", "kai")).toEqual({ sketchKey: json.key, sketchCandidates: ["meetgreet/kai/sketch/1-0.png", json.key] });
    expect([...r2.files]).toEqual([[json.key, "image/png"], [json.key.replace(".png", "-s.webp"), "image/webp"]]);
    const log = await f.db.auditLog.findFirstOrThrow({ where: { action: "meetgreet.sketch.upload" } });
    expect(log.metadata).toMatchObject({ key: json.key, name: "fuku.png", selected: true });
  });

  it("もう確定した 1 枚があれば、置き換えずに候補へ足す (ライブも同じ)", async () => {
    const first = await send("live", "live");
    const second = await send("live", "live");
    expect([first.json.selected, second.json.selected]).toEqual([true, false]);
    expect(await row("live", "live")).toEqual({ sketchKey: first.json.key, sketchCandidates: [first.json.key, second.json.key] });
  });

  it("使えないファイルと、機密の高い回は、理由を返して何も置かない", async () => {
    const text = await send("meetgreet", "kai", new Blob(["文字"], { type: "image/png" }));
    expect([text.status, text.json.error]).toEqual([400, "画像として読めませんでした。PNG・JPEG・WebP の画像を選んでください"]);
    const secret = await send("meetgreet", "kai", undefined, "confidential");
    expect([secret.status, secret.json.error]).toEqual([400, "この回は機密レベルが高いため、スケッチを置けません"]);
    const gone = await send("meetgreet", "kieta");
    expect([gone.status, gone.json.error]).toEqual([400, "この回が見つかりません"]);
    expect(r2.files.size).toBe(0);
    expect((await row("meetgreet", "kai")).sketchKey).toBeNull();
  });
});
