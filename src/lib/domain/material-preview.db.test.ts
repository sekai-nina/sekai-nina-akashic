/**
 * 素材の一覧に出す中身を、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRlsDb } from "@/test/rls-db";

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const OWNER = { id: "owner", role: "admin", clearance: "restricted" };
const MEMBER = { id: "member", role: "member", clearance: "internal" };

describe.skipIf(!ADMIN_URL)("素材の中身 (ローカル DB)", () => {
  let db: PrismaClient;
  let lib: typeof import("@/lib/db");
  let preview: typeof import("./material-preview");
  let dossiers: typeof import("./dossiers");

  beforeAll(async () => {
    const { PrismaClient } = await import("@prisma/client");
    const url = new URL(ADMIN_URL!);
    const root = new PrismaClient({ datasources: { db: { url: url.href } } });
    await root.$executeRawUnsafe('DROP DATABASE IF EXISTS "material_preview" WITH (FORCE)');
    await root.$executeRawUnsafe('CREATE DATABASE "material_preview"');
    await root.$disconnect();
    url.pathname = "/material_preview";
    const { runtimeUrl } = await setupRlsDb(url.href);
    process.env.DATABASE_URL = runtimeUrl;
    process.env.DIRECT_URL = url.href;
    lib = await import("@/lib/db");
    db = lib.prismaInternal;
    [preview, dossiers] = await Promise.all([import("./material-preview"), import("./dossiers")]);

    await db.user.createMany({ data: [OWNER, MEMBER].map((u) => ({ id: u.id, role: u.role as "admin", clearance: u.clearance as "internal", email: `${u.id}@example.com`, name: u.id, passwordHash: "" })) });
    await db.asset.createMany({
      data: [
        { id: "talk", kind: "text", title: "山田トーク 1" },
        { id: "blog", kind: "text", title: "ブログ" },
        { id: "movie", kind: "video", title: "動画", description: "動画の説明" },
        { id: "secret", kind: "text", title: "機密", classification: "confidential", description: "機密の説明" },
      ],
    });
    await db.assetText.createMany({
      data: [
        { assetId: "talk", textType: "message_body", content: "あ".repeat(601) },
        { assetId: "blog", textType: "body", content: `{{IMG:abc}}\n${"い".repeat(240)}{{IMG:def}}` },
        { assetId: "blog", textType: "note", content: "内部のメモ" },
        { assetId: "secret", textType: "body", content: "機密の本文" },
      ],
    });
    await db.videoCaption.create({ data: { assetId: "movie", source: "youtube_auto", text: "う".repeat(5000), segments: [{ s: 0, e: 4, t: "はじめ" }, { s: 700, e: 704, t: "手前" }, { s: 752, e: 756, t: "その時" }, { s: 760, e: 764, t: "続き" }, { s: 800, e: 804, t: "先" }] } });
    await db.repoCollection.createMany({ data: [{ id: "open", name: "", groups: [], query: "" }, { id: "closed", name: "", groups: [], query: "", classification: "confidential" }] });
    await db.repoTweet.createMany({ data: [{ collectionId: "open", tweetId: "1", text: "レポ", url: "https://x.com/a/status/1" }, { collectionId: "closed", tweetId: "2", text: "機密のレポ", url: "https://x.com/a/status/2" }] });
    await db.dossier.create({ data: { id: "d", ownerId: "owner", title: "", viewMode: "clearance" } });
    await db.dossierItem.createMany({
      data: [
        ...["talk", "blog", "movie", "secret"].map((assetId) => ({ dossierId: "d", assetId })),
        { dossierId: "d", kind: "external_link", externalUrl: "https://x.com/a/status/1\nhttps://x.com/a/status/2" },
      ],
    });
  }, 60_000);
  afterAll(async () => {
    await Promise.all([lib?.prisma.$disconnect(), lib?.prismaInternal.$disconnect()]);
  });

  const page = async (user: typeof OWNER) => {
    const p = await dossiers.getDossierPage(user, "d", { withNinaMedia: false, previews: true });
    if (p?.kind !== "detail") throw new Error("企画が見えない");
    return p;
  };

  it("長い文は切り、画像の位置印は落とす。メモの類は出さない", async () => {
    const { previews, dossier } = await page(OWNER);
    expect(previews.get("talk")).toEqual([{ type: "message_body", text: "あ".repeat(600), more: true }]);
    expect(previews.get("blog")).toEqual([{ type: "body", text: "い".repeat(240), more: false }]);
    expect(previews.get("movie")!.map((t) => [t.type, t.text.length, t.more])).toEqual([["asset_description", 5, false], ["caption", 240, true]]);
    // 全文は一覧の読み込みに含めない
    expect(dossier.items.every((i) => !i.asset || i.asset.texts.length === 0)).toBe(true);
  });

  it("見えない素材・見えない収集のレポの文は出さない", async () => {
    const { previews, tweets } = await page(MEMBER);
    expect([...previews.keys()].sort()).toEqual(["blog", "movie", "talk"]);
    expect([...tweets.keys()]).toEqual(["1"]);
    expect([...(await page(OWNER)).tweets.keys()].sort()).toEqual(["1", "2"]);
  });

  it("続きは全文を返す。見えない素材は空", async () => {
    expect(await preview.loadMaterialTexts("internal", "talk")).toEqual([{ type: "message_body", text: "あ".repeat(601), more: false }]);
    expect(await preview.loadMaterialTexts("internal", "secret")).toEqual([]);
    expect((await preview.loadMaterialTexts("restricted", "secret")).map((t) => t.type)).toEqual(["body", "asset_description"]);
  });

  it("一覧のカードは、見える素材だけを、頼んだ時刻の字幕つきで返す", async () => {
    const refs = [{ id: "talk" }, { id: "movie", sec: 754 }, { id: "movie", sec: 30 }, { id: "secret", sec: 1 }, { id: "nai" }];
    const cards = await lib.withClearance("internal", (tx) => preview.loadMaterialCards(tx, refs));
    expect([...cards.keys()]).toEqual(["talk", "movie@754", "movie@30"]);
    expect(cards.get("talk")!.preview.talk).toBe(true);
    expect(cards.get("movie@754")!.line).toBe("その時\n続き");
    expect(cards.get("movie@30")!.line).toBeUndefined();
  });

  it("素材の整理の画面には、今までどおり本文を全部渡す", async () => {
    const p = await dossiers.getDossierPage(OWNER, "d", { withNinaMedia: false });
    expect(p?.kind === "detail" && p.dossier.items[0].asset?.texts[0].content.length).toBe(601);
  });
});
