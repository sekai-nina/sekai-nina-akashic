/**
 * 聖地を限定にする・消すと、公開リポジトリの今あるファイルからすぐ消えることを、本番と同じ RLS をかけた実 DB で確かめる。
 * GitHub は偽物 (path → 中身の Map)。動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { gitBlobSha } from "@/lib/github/blob";
import { setupRlsDb } from "@/test/rls-db";

const repo = vi.hoisted(() => ({ files: new Map<string, string>(), messages: [] as string[], down: false, conflicts: 0 }));
vi.mock("@/lib/github/client", async (original) => {
  const real = await original<typeof import("@/lib/github/client")>();
  const alive = () => {
    if (repo.down) throw new real.GithubApiError(0, "GitHub に接続できません");
  };
  return {
    ...real,
    isGithubConfigured: () => true,
    getBranchHead: async () => (alive(), { commitSha: "c", treeSha: "t" }),
    getTreeBlobs: async () => new Map([...repo.files].map(([p, c]) => [p, gitBlobSha(c)])),
    getBlobText: async (sha: string) => [...repo.files.values()].find((c) => gitBlobSha(c) === sha)!,
    commitFiles: async (i: { message: string; files: { path: string; content: string }[] }) => {
      if (repo.conflicts-- > 0) throw new real.GithubApiError(422, "進んでいる");
      for (const f of i.files) repo.files.set(f.path, f.content);
      repo.messages.push(i.message);
      return { commitSha: `c${repo.messages.length}`, url: "https://example.com/commit" };
    },
  };
});
vi.mock("@/lib/places/google-maps-preview", () => ({ addCardPreviews: async (body: string) => ({ body, names: [] }) }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const OWNER = { id: "owner", role: "admin", clearance: "restricted" };
const SHOP = "ひみつ食堂 架空店";
const URL_ = "https://maps.google.com/?cid=111&g_mp=abc";
const LEAK = /ひみつ食堂|cid=111|35\.1234|139\.7654/;

describe.skipIf(!ADMIN_URL)("限定にした聖地をサイトから取り除く (ローカル DB)", () => {
  let db: PrismaClient;
  let lib: typeof import("@/lib/db");
  let articles: typeof import("./articles");
  let places: typeof import("./places");
  let dossiers: typeof import("./dossiers");
  let gen: typeof import("./article-generate");
  let load: typeof import("./dossier-article");
  let visits: typeof import("./article-places");

  beforeAll(async () => {
    const { PrismaClient } = await import("@prisma/client");
    const url = new URL(ADMIN_URL!);
    const root = new PrismaClient({ datasources: { db: { url: url.href } } });
    await root.$executeRawUnsafe('DROP DATABASE IF EXISTS "place_takedown" WITH (FORCE)');
    await root.$executeRawUnsafe('CREATE DATABASE "place_takedown"');
    await root.$disconnect();
    url.pathname = "/place_takedown";
    const { runtimeUrl } = await setupRlsDb(url.href);
    process.env.DATABASE_URL = runtimeUrl;
    process.env.DIRECT_URL = url.href;
    process.env.ARTICLE_FOOTNOTE_TIMES = "1";
    lib = await import("@/lib/db");
    db = lib.prismaInternal;
    [articles, places, dossiers, gen, load, visits] = await Promise.all([
      import("./articles"), import("./places"), import("./dossiers"), import("./article-generate"), import("./dossier-article"), import("./article-places"),
    ]);
  }, 60_000);
  afterAll(async () => {
    await Promise.all([lib?.prisma.$disconnect(), lib?.prismaInternal.$disconnect()]);
  });

  beforeEach(reset);
  async function reset() {
    Object.assign(repo, { files: new Map(), messages: [], down: false, conflicts: 0 });
    await db.$executeRaw`TRUNCATE "User", "Asset", "Dossier", "Article", "Entity", "Place", "AuditLog" CASCADE`;
    await db.user.create({ data: { id: OWNER.id, email: "owner@example.com", name: "owner", passwordHash: "", role: "admin", clearance: "restricted" } });
    await db.dossier.create({ data: { id: "d1", ownerId: "owner", title: "架空のおでかけ", articleTemplate: "outing" } });
    await db.dossierPlaceCandidate.create({ data: { id: "c1", dossierId: "d1", name: SHOP, latitude: 35.1234567, longitude: 139.7654321, googleMapsUrl: URL_, address: "架空県 1-1" } });
  }

  const article = () => db.article.findFirstOrThrow({ include: { tweet: true } });
  const file = async () => repo.files.get((await article()).path)!;
  const push = () => articles.pushDirtyArticles();

  /** 候補の座標とカードが、直す前の書き出しで公開リポジトリに出てしまっている状態を作る */
  async function leak() {
    const a = await article();
    const { renderArticleMarkdown } = await import("@/lib/articles/frontmatter");
    const text = renderArticleMarkdown({ ...a, sources: (await db.articleSource.findMany({ where: { articleId: a.id } })) }).markdown;
    repo.files.set(a.path, text);
    await db.article.update({ where: { id: a.id }, data: { githubSha: gitBlobSha(text), dirty: false, editedAt: null } });
  }

  /** 企画の候補のまま (聖地にする前に) 記事を作って公開する */
  async function publishFromCandidate(body = "二人で出かけた。\n\n## 夕食\n\n- 食べた") {
    const target = { kind: "dossier" as const, dossier: (await load.getDossierForArticle(OWNER, "d1"))! };
    const r = await gen.saveArticle(OWNER, target, undefined, [], { body, tags: [], title: null, date: "2026-08-01", dateDisplay: null }, { reviewed: true, placeCards: { shown: [SHOP], skip: [] } });
    expect(r).toMatchObject({ ok: true });
    await db.article.updateMany({ data: { draft: false, needsReview: false, articleUpdatedAt: new Date("2026-08-02") } });
    await push();
    // 今の書き出しでは、登録するまで座標もカードも出ない
    expect(await file()).not.toMatch(/35\.1234|139\.7654|cardlink|google_maps_url/);
    await leak();
    expect(await file()).toMatch(/cid=111/);
    repo.messages = [];
  }

  it("候補のまま公開した記事の店を限定の聖地にすると、座標もカードもすぐ消える", async () => {
    await publishFromCandidate();
    await db.articleTweet.deleteMany();
    const before = await file();
    const r = await dossiers.promotePlaceCandidate(OWNER, "c1", "confidential");
    expect(r.takedown).toMatchObject({ state: "removed", mentions: [] });
    const after = await file();
    expect(after).not.toMatch(LEAK);
    // 更新マークの元 (updated_at) と文章は同じ。告知の順番待ちにも入らない
    expect(after.match(/^updated_at:.*$/m)?.[0]).toBe(before.match(/^updated_at:.*$/m)![0]);
    expect(after).toContain("- 食べた");
    const a = await article();
    expect(a.tweet).toBeNull();
    expect(a).toMatchObject({ dirty: false, editedAt: null, githubSha: gitBlobSha(after) });
    // 公開リポジトリのコミットの文に店の名前を書かない
    expect(repo.messages).toHaveLength(1);
    expect(repo.messages[0]).not.toMatch(LEAK);
    // 次の push で戻ってこない
    await db.article.updateMany({ data: { dirty: true, editedAt: new Date() } });
    await push();
    expect(await file()).not.toMatch(LEAK);
  });

  it("公開に戻して push すると、地図の場所とカードがまた出る", async () => {
    await publishFromCandidate();
    const { placeId } = await dossiers.promotePlaceCandidate(OWNER, "c1", "confidential");
    await places.updatePlace(placeId!, { classification: "internal" }, "restricted");
    expect(await file()).not.toMatch(LEAK);
    expect(await article()).toMatchObject({ dirty: true });
    await push();
    const text = await file();
    expect(text).toContain(`place_id: ${placeId}`);
    expect(text).toMatch(/```cardlink\n[^`]*cid=111/);
    expect(text).not.toContain("google_maps_url");
  });

  it("書きかけの変更は送らない。限定の聖地だけが消え、書きかけは未送信のまま残る", async () => {
    await publishFromCandidate();
    const { placeId } = await dossiers.promotePlaceCandidate(OWNER, "c1", "internal");
    await push();
    const a = await article();
    await db.article.update({ where: { id: a.id }, data: { body: `${a.body}\n\n書きかけの文`, dirty: true, editedAt: new Date() } });
    const r = await places.updatePlace(placeId!, { classification: "confidential" }, "restricted");
    expect(r.takedown).toMatchObject({ state: "removed" });
    const text = await file();
    expect(text).not.toMatch(LEAK);
    expect(text).not.toContain("書きかけの文");
    expect(await article()).toMatchObject({ dirty: true, githubSha: gitBlobSha(text) });
    // 衝突せずに次の push で送れる
    expect(await push()).toMatchObject({ pushed: 1, conflicts: 0 });
    expect(await file()).toContain("書きかけの文");
    expect(await file()).not.toMatch(LEAK);
  });

  it("非公開にした記事のファイルと、GitHub で直されて衝突している記事からも消える", async () => {
    await publishFromCandidate();
    await db.article.updateMany({ data: { draft: true } });
    const path = (await article()).path;
    repo.files.set(path, `${repo.files.get(path)}\nGitHub で足した行\n`);
    const sha = (await article()).githubSha;
    expect((await dossiers.promotePlaceCandidate(OWNER, "c1", "restricted")).takedown).toMatchObject({ state: "removed" });
    expect(await file()).not.toMatch(LEAK);
    expect(await file()).toContain("GitHub で足した行");
    // 衝突の印は、人が取り込みで直すまで残す
    expect((await article()).githubSha).toBe(sha);
  });

  it("GitHub に送れなければ失敗を残し、もう一度保存すると消える", async () => {
    await publishFromCandidate();
    repo.down = true;
    const r = await dossiers.promotePlaceCandidate(OWNER, "c1", "confidential");
    expect(r.takedown).toMatchObject({ state: "failed" });
    const { lastTakedown } = await import("./place-takedown");
    expect((await lastTakedown(r.placeId!))?.result.state).toBe("failed");
    expect(await article()).toMatchObject({ dirty: true });
    expect(await file()).toMatch(LEAK);
    repo.down = false;
    // 読んでから書くまでに別の push が入っても、読み直して送る
    repo.conflicts = 1;
    await places.updatePlace(r.placeId!, { classification: "confidential" }, "restricted");
    expect(await file()).not.toMatch(LEAK);
    expect((await lastTakedown(r.placeId!))?.result.state).toBe("removed");
  });

  it("文章に書いた店名は変えずに、残っている記事を知らせる", async () => {
    await publishFromCandidate(`二人で出かけた。\n\n## 夕食\n\n- ${SHOP}で食べた`);
    const r = await dossiers.promotePlaceCandidate(OWNER, "c1", "confidential");
    expect(r.takedown).toMatchObject({ state: "removed", mentions: ["架空のおでかけ"], locates: [] });
    expect(await file()).toContain(`- ${SHOP}で食べた`);
    expect(await file()).not.toMatch(/cid=111|35\.1234|cardlink/);
  });

  it("名前と URL と公開範囲をいちどに直しても、送る前に限定にしても、古い写しが残らない", async () => {
    for (const together of [true, false]) {
      await publishFromCandidate();
      const { placeId } = await dossiers.promotePlaceCandidate(OWNER, "c1", "internal");
      const renamed = { canonicalName: "あたらしい食堂", googleMapsUrl: "https://maps.google.com/?cid=777" };
      if (!together) await places.updatePlace(placeId!, renamed, "restricted");
      const r = await places.updatePlace(placeId!, { ...(together ? renamed : {}), classification: "confidential" }, "restricted");
      expect(r.takedown).toMatchObject({ state: "removed" });
      expect(await file()).not.toMatch(LEAK);
      if (together) await reset();
    }
  });

  it("記事から外して送らないまま限定にしても、公開リポジトリから消える", async () => {
    await publishFromCandidate();
    const { placeId } = await dossiers.promotePlaceCandidate(OWNER, "c1", "internal");
    await db.articlePlace.deleteMany({ where: { placeId: placeId! } });
    await db.article.update({ where: { id: (await article()).id }, data: { body: "書き直した文", frontmatterExtra: {}, dirty: true } });
    const r = await places.updatePlace(placeId!, { classification: "confidential" }, "restricted");
    expect(r.takedown).toMatchObject({ state: "removed" });
    expect(await file()).not.toMatch(LEAK);
    expect(await file()).not.toContain("書き直した文");
  });

  it("登録していない場所が載ったままの記事を、1 本だけ直せる。更新マークは変わらない", async () => {
    await publishFromCandidate();
    const before = await file();
    const { takeDownUnregistered } = await import("./place-takedown");
    expect(await takeDownUnregistered((await article()).id)).toMatchObject({ state: "removed" });
    const after = await file();
    expect(after).not.toMatch(LEAK);
    expect(after.match(/^updated_at:.*$/m)?.[0]).toBe(before.match(/^updated_at:.*$/m)![0]);
    expect(await article()).toMatchObject({ dirty: false, githubSha: gitBlobSha(after) });
  });

  it("文章に住所や地図の URL が残るときは、名前だけのときと分けて知らせる", async () => {
    await publishFromCandidate(`二人で出かけた。\n\n## 夕食\n\n- [地図](https://maps.google.com/?cid=111)の店で食べた`);
    const r = await dossiers.promotePlaceCandidate(OWNER, "c1", "confidential");
    expect(r.takedown).toMatchObject({ mentions: [], locates: ["架空のおでかけ"] });
  });

  it("候補を公開の聖地に登録すると push 待ちになり、次の push で座標とカードが出る", async () => {
    await publishFromCandidate();
    await db.article.updateMany({ data: { dirty: true } });
    await push();
    expect(await file()).not.toMatch(LEAK);
    const { placeId } = await dossiers.promotePlaceCandidate(OWNER, "c1", "internal");
    expect(await article()).toMatchObject({ dirty: true });
    await push();
    expect(await file()).toContain(`place_id: ${placeId}`);
    expect(await file()).toMatch(/```cardlink\n[^`]*cid=111/);
  });

  it("企画とつながない登録でも、同じ場所を直書きした記事だけが push 待ちになる。開いている編集画面は止めない", async () => {
    await publishFromCandidate();
    await push();
    await db.article.updateMany({ data: { dirty: false, editedAt: null } });
    await db.article.create({ data: { shortId: "zzzzzzz", path: "event/よその記事.md", title: "よその記事", body: `${SHOP}の名前だけ` } });
    const before = await db.article.findFirstOrThrow({ where: { title: "架空のおでかけ" } });
    await places.createPlace({ canonicalName: SHOP, latitude: 35.1234567, longitude: 139.7654321, googleMapsUrl: URL_, classification: "internal" }, "restricted");
    const after = await db.article.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.dirty).toBe(true);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(await db.article.findFirstOrThrow({ where: { title: "よその記事" } })).toMatchObject({ dirty: false });
    await push();
    expect(repo.files.get(before.path)).toMatch(/google_maps_url: https:\/\/maps\.google\.com\/\?cid=111/);
  });

  it("聖地を消しても、直書き・カードともサイトに残らない", async () => {
    await publishFromCandidate();
    const { placeId } = await dossiers.promotePlaceCandidate(OWNER, "c1", "internal");
    await push();
    expect(await file()).toMatch(LEAK);
    expect(await places.deletePlace(placeId!, "restricted")).toMatchObject({ state: "removed" });
    expect(await file()).not.toMatch(LEAK);
    expect(await article()).toMatchObject({ dirty: false });
    expect((await article()).body).not.toMatch(LEAK);
  });

  it("名前・URL・位置を直すと、次の push で古い値が残らない。そのあと限定にしても消える", async () => {
    await publishFromCandidate();
    const { placeId } = await dossiers.promotePlaceCandidate(OWNER, "c1", "internal");
    await push();
    await places.updatePlace(placeId!, { canonicalName: "あたらしい食堂", googleMapsUrl: "https://maps.google.com/?cid=777", latitude: 34.5678901, longitude: 138.5432109 }, "restricted");
    await push();
    const text = await file();
    expect(text).not.toMatch(LEAK);
    expect(text).toMatch(/title: "あたらしい食堂"[^`]*place_id/);
    // 時刻のミリ秒 (3 桁) にたまたま当たらないよう、位置は 4 桁で見る
    for (const v of [/cid=777/, /34\.5678/, /138\.5432/]) expect(text).toMatch(v);
    await places.updatePlace(placeId!, { classification: "confidential" }, "restricted");
    expect(await file()).not.toMatch(/あたらしい食堂|cid=777|34\.5678|138\.5432/);
  });

  it("記事の画面で限定の聖地を付けたときも、同じ場所の直書きが消える", async () => {
    await publishFromCandidate();
    await db.entity.create({ data: { id: "e1", type: "place", canonicalName: "別の名で登録した店" } });
    await db.place.create({ data: { id: "p1", entityId: "e1", latitude: 1, longitude: 2, googleMapsUrl: URL_, classification: "confidential" } });
    const a = await article();
    expect(await visits.saveArticlePlaces(a.shortId, a.updatedAt, [{ placeId: "p1", certainty: "confirmed", certaintyNote: "" }], { id: OWNER.id }, "restricted")).toEqual({ ok: true, changed: true });
    expect(await file()).not.toMatch(LEAK);
  });

  it("記事に関係のない限定の聖地では、何も送らない", async () => {
    await publishFromCandidate();
    const before = await file();
    await places.createPlace({ canonicalName: "無関係な場所", latitude: 1, longitude: 2, classification: "confidential" }, "restricted");
    expect(repo.messages).toEqual([]);
    expect(await file()).toBe(before);
  });
});
