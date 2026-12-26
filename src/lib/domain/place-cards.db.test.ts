/**
 * おでかけの記事を作るときの場所のカードを、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { toArticleEditValues } from "@/lib/articles/edit";
import { setupRlsDb } from "@/test/rls-db";

// 店の写真と住所は外から取るので、テストでは足さない
vi.mock("@/lib/places/google-maps-preview", () => ({ addCardPreviews: async (body: string) => ({ body, names: [] }) }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const OWNER = { id: "owner", role: "admin", clearance: "restricted" };
const BODY = "二人で出かけた。\n\n## 映画\n\n- 観た\n\n## 餃子\n\n- みんみん亭で食べた";
const draft = (body = BODY) => ({ body, tags: [], title: null, date: "2026-08-01", dateDisplay: null });

describe.skipIf(!ADMIN_URL)("場所のカード (ローカル DB)", () => {
  let db: PrismaClient;
  let lib: typeof import("@/lib/db");
  let gen: typeof import("./article-generate");
  let articles: typeof import("./articles");
  let places: typeof import("./article-places");
  let load: typeof import("./dossier-article");
  let facts: typeof import("./shape-facts");
  let workflow: typeof import("./dossier-article-workflow");

  beforeAll(async () => {
    const { PrismaClient } = await import("@prisma/client");
    const url = new URL(ADMIN_URL!);
    const root = new PrismaClient({ datasources: { db: { url: url.href } } });
    await root.$executeRawUnsafe('DROP DATABASE IF EXISTS "place_cards" WITH (FORCE)');
    await root.$executeRawUnsafe('CREATE DATABASE "place_cards"');
    await root.$disconnect();
    url.pathname = "/place_cards";
    const { runtimeUrl } = await setupRlsDb(url.href);
    process.env.DATABASE_URL = runtimeUrl;
    process.env.DIRECT_URL = url.href;
    delete process.env.ARTICLES_GITHUB_TOKEN;
    lib = await import("@/lib/db");
    db = lib.prismaInternal;
    [gen, articles, places, load, facts, workflow] = await Promise.all([
      import("./article-generate"), import("./articles"), import("./article-places"), import("./dossier-article"), import("./shape-facts"), import("./dossier-article-workflow"),
    ]);
  }, 60_000);
  afterAll(async () => {
    await Promise.all([lib?.prisma.$disconnect(), lib?.prismaInternal.$disconnect()]);
  });

  beforeEach(async () => {
    await db.$executeRaw`TRUNCATE "User", "Asset", "Dossier", "Article", "Entity", "Place", "AuditLog" CASCADE`;
    await db.user.create({ data: { id: OWNER.id, email: "owner@example.com", name: "owner", passwordHash: "", role: "admin", clearance: "restricted" } });
    await db.dossier.create({ data: { id: "d1", ownerId: "owner", title: "【試し】餃子の日", articleTemplate: "outing" } });
    await db.entity.createMany({ data: [{ id: "e1", type: "place", canonicalName: "みんみん亭" }, { id: "e2", type: "place", canonicalName: "秘密の家" }] });
    await db.place.createMany({
      data: [
        { id: "p1", entityId: "e1", latitude: 36.5, longitude: 139.8, classification: "internal" },
        { id: "p2", entityId: "e2", latitude: 36.6, longitude: 139.9, classification: "confidential" },
      ],
    });
    await db.dossierPlaceCandidate.createMany({
      data: [
        { dossierId: "d1", name: "", placeId: "p1", sortOrder: 0 },
        { dossierId: "d1", name: "どこかの海", latitude: 35.1, longitude: 139.1, sortOrder: 1, note: "内部のメモ" },
        { dossierId: "d1", name: "名前だけの店", sortOrder: 2 },
        { dossierId: "d1", name: "", placeId: "p2", sortOrder: 3 },
      ],
    });
  });

  const target = async () => ({ kind: "dossier" as const, dossier: (await load.getDossierForArticle(OWNER, "d1"))! });
  const SHOWN = ["みんみん亭", "どこかの海", "名前だけの店"];
  const save = async (over: { body?: string; shown?: string[]; skip?: string[] } = {}) =>
    gen.saveArticle(OWNER, await target(), undefined, [], draft(over.body), { reviewed: true, placeCards: { shown: over.shown ?? SHOWN, skip: over.skip ?? [] } });
  const article = () => db.article.findFirstOrThrow();

  it("案内に渡す場所は、記事に出せるものだけ。メモは渡さない", async () => {
    const w = await workflow.requireDossierArticleWorkflow(OWNER, "d1", null);
    const f = (await facts.loadGuideFacts(OWNER, w))!;
    expect(f.places.map((p) => p.name)).toEqual(SHOWN);
    expect(f.hiddenPlaces).toBe(1);
    expect(JSON.stringify(f)).not.toMatch(/内部のメモ|秘密の家/);
  });

  it("作った記事の本文は、案内と同じ所にカードが入る。機密の場所は出ない", async () => {
    expect(await save()).toMatchObject({ ok: true });
    const { body } = await article();
    expect(body).toMatch(/## 餃子\n\n- みんみん亭で食べた\n\n```cardlink\n[^`]*title: "みんみん亭"[^`]*place_id: p1[^`]*```\n\n## 場所\n\n```cardlink\n[^`]*title: "どこかの海"/);
    expect(body.match(/```cardlink/g)).toHaveLength(2);
    expect(body).not.toMatch(/名前だけの店|秘密の家|\{\{/);
  });

  it("「入れない」にした場所は入らない", async () => {
    await save({ skip: ["みんみん亭", "どこかの海"] });
    expect((await article()).body).not.toContain("cardlink");
  });

  it("見せた場所と企画の場所が違えば、記事を作らずに止める", async () => {
    await expect(save({ shown: SHOWN.slice(1) })).rejects.toThrow("企画の場所が変わりました");
    expect(await db.article.count()).toBe(0);
  });

  it("記事ができたあとは、消したカード・動かしたカード・あとから足した場所のどれも、本文を変えない", async () => {
    await save();
    const made = await article();
    const card = made.body.match(/```cardlink\n[^`]*title: "みんみん亭"[^`]*```/)![0];
    // 1 つは冒頭へ動かし、もう 1 つは消す
    const edited = `${card}\n\n${BODY}`;
    const values = { ...toArticleEditValues(made), body: edited };
    expect(await articles.updateArticle(made.shortId, made.updatedAt, values, { id: "owner" })).toMatchObject({ ok: true });
    const next = await article();
    expect(await articles.updateArticle(made.shortId, next.updatedAt, { ...values, title: "題だけ直す" }, { id: "owner" })).toMatchObject({ ok: true });
    expect((await article()).body).toBe(edited);

    // 企画に場所を足す: 記事の場所には付き、本文はそのまま
    await db.entity.create({ data: { id: "e3", type: "place", canonicalName: "あとの店" } });
    await db.place.create({ data: { id: "p3", entityId: "e3", latitude: 35, longitude: 139, classification: "internal" } });
    await db.dossierPlaceCandidate.create({ data: { dossierId: "d1", name: "", placeId: "p3", sortOrder: 4 } });
    await lib.withSession(OWNER, (tx) => places.linkPlaceToDossierArticles(tx, "d1", "p3"));
    expect((await db.articlePlace.findMany({ where: { articleId: made.id } })).map((r) => r.placeId)).toContain("p3");
    // 素材の反映 (追記) を通しても、カードは増えない
    await gen.saveArticle(OWNER, { ...(await target()), articleId: made.id }).catch(() => null);
    expect((await article()).body).toBe(edited);
  });
});
