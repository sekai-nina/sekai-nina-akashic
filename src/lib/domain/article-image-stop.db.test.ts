/**
 * 本文の画像を確かめるまで、どの入口からもサイトに出ないことを、本番と同じ RLS をかけた実 DB で確かめる。
 * GitHub は偽物。動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { figureMarkdown } from "@/lib/articles/body-images";
import { gitBlobSha } from "@/lib/github/blob";
import { setupRlsDb } from "@/test/rls-db";

const repo = vi.hoisted(() => ({ files: new Map<string, string>(), commits: 0 }));
vi.mock("@/lib/github/client", async (original) => ({
  ...(await original<typeof import("@/lib/github/client")>()),
  isGithubConfigured: () => true,
  getBranchHead: async () => ({ commitSha: "c", treeSha: "t" }),
  getTreeBlobs: async () => new Map([...repo.files].map(([p, c]) => [p, gitBlobSha(c)])),
  getBlobText: async (sha: string) => [...repo.files.values()].find((c) => gitBlobSha(c) === sha)!,
  commitFiles: async (i: { files: { path: string; content: string }[] }) => {
    for (const f of i.files) repo.files.set(f.path, f.content);
    return { commitSha: `c${++repo.commits}`, url: "https://example.com/commit" };
  },
}));
const put = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/r2", () => ({
  isR2Configured: () => true,
  getR2PublicUrl: (key: string) => `https://r2.example.com/${key}`,
  uploadToR2: async (key: string) => (put.push(key), `https://r2.example.com/${key}`),
}));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const OWNER = { id: "owner", role: "admin" as const, clearance: "restricted" as const };
const PHOTO = `https://r2.example.com/articles/u/${"a".repeat(32)}.webp`;
const OTHER = `https://r2.example.com/articles/u/${"b".repeat(32)}.webp`;
const ofAsset = (id: string) => `https://r2.example.com/articles/a/${id}/0123456789abcdef.webp`;

describe.skipIf(!ADMIN_URL)("本文の画像を確かめるまで送らない (ローカル DB)", () => {
  let db: PrismaClient;
  let lib: typeof import("@/lib/db");
  let articles: typeof import("./articles");
  let runs: typeof import("./article-push-run");
  let images: typeof import("./article-images");

  beforeAll(async () => {
    const { PrismaClient } = await import("@prisma/client");
    const url = new URL(ADMIN_URL!);
    const root = new PrismaClient({ datasources: { db: { url: url.href } } });
    await root.$executeRawUnsafe('DROP DATABASE IF EXISTS "article_images" WITH (FORCE)');
    await root.$executeRawUnsafe('CREATE DATABASE "article_images"');
    await root.$disconnect();
    url.pathname = "/article_images";
    const { runtimeUrl } = await setupRlsDb(url.href);
    process.env.DATABASE_URL = runtimeUrl;
    process.env.DIRECT_URL = url.href;
    lib = await import("@/lib/db");
    db = lib.prismaInternal;
    [articles, runs, images] = await Promise.all([import("./articles"), import("./article-push-run"), import("./article-images")]);
  }, 60_000);
  afterAll(async () => {
    await Promise.all([lib?.prisma.$disconnect(), lib?.prismaInternal.$disconnect()]);
  });

  beforeEach(async () => {
    repo.files.clear();
    repo.commits = 0;
    put.length = 0;
    await db.$executeRaw`TRUNCATE "User", "Asset", "Dossier", "Article", "AuditLog" CASCADE`;
    await db.user.create({ data: { id: OWNER.id, email: "owner@example.com", name: "owner", passwordHash: "", role: "admin", clearance: "restricted" } });
    await db.asset.createMany({
      data: (
        [
          ["ok1", "架空の写真", "public"],
          ["secret1", "架空の限定の題", "confidential"],
          ["talk1", "坂井新奈トーク 2026.1.1 9:00", "internal"],
        ] as const
      ).map(([id, title, classification]) => ({ id, title, classification, kind: "image" as const, status: "organized" as const, thumbnailUrl: `https://img.example.com/${id}.webp`, createdById: "owner", updatedById: "owner" })),
    });
  });

  async function write(body: string, data: { draft?: boolean; shortId?: string } = {}) {
    const shortId = data.shortId ?? "hon1";
    return db.article.create({
      data: { shortId, path: `item/${shortId}.md`, title: `架空のコラム ${shortId}`, type: "item", body, draft: data.draft ?? false, dirty: true, date: new Date("2026-08-01"), publishedAt: new Date("2026-08-01"), articleUpdatedAt: new Date("2026-08-01") },
    });
  }
  const row = () => db.article.findFirstOrThrow({ where: { shortId: "hon1" } });
  const text = () => repo.files.get("item/hon1.md");

  it("選んでいない写真があると、公開・まとめて push・1 本の push のどれも送らず、記事は元のまま", async () => {
    await write(`文\n\n${figureMarkdown(PHOTO, "説明")}`, { draft: true });
    const before = await row();
    const stop = [{ shortId: "hon1", images: [{ url: PHOTO, state: "ask", note: "説明" }] }];
    expect(await runs.runSiteVisibility(OWNER, "hon1", false)).toMatchObject({ ok: false, imageStops: stop });
    expect(await runs.runPush(OWNER, null, [], ["hon1"])).toMatchObject({ ok: false, imageStops: stop });
    expect(await row()).toEqual(before);
    await db.article.updateMany({ data: { draft: false } });
    await expect(articles.pushDirtyArticles(null, { shortId: "hon1" })).rejects.toMatchObject({ imageStops: stop });
    expect(repo.commits).toBe(0);
  });

  it("「自分で撮った」なら出て、次からは聞かない。写真を足すと、足した分だけ聞く", async () => {
    await write(figureMarkdown(PHOTO, ""), { draft: true });
    expect(await runs.runSiteVisibility(OWNER, "hon1", false, undefined, undefined, { [PHOTO]: { kind: "own" } })).toMatchObject({ ok: true });
    expect(text()).toContain(PHOTO);
    await db.article.updateMany({ data: { body: `直した文\n\n${figureMarkdown(PHOTO, "")}`, dirty: true, editedAt: new Date() } });
    expect(await runs.runPush(OWNER, null, ["hon1"], [])).toMatchObject({ ok: true });
    expect(text()).toContain("直した文");
    await db.article.updateMany({ data: { body: `${figureMarkdown(PHOTO, "")}\n\n${figureMarkdown(OTHER, "")}`, dirty: true, editedAt: new Date() } });
    expect(await runs.runPush(OWNER, null, ["hon1"], [])).toMatchObject({ ok: false, imageStops: [{ images: [{ url: OTHER }] }] });
  });

  it("「引用」は引用元を説明に書いてから出す。ほかの理由で止まれば本文を戻す", async () => {
    await write(`${figureMarkdown(PHOTO, "説明")}\n\n${figureMarkdown(OTHER, "")}`);
    const before = await row();
    const quote = { [PHOTO]: { kind: "quote" as const, source: "架空のページ" } };
    expect(await runs.runPush(OWNER, null, ["hon1"], [], undefined, undefined, quote)).toMatchObject({ ok: false, imageStops: [{ images: [{ url: OTHER }] }] });
    expect((await row()).body).toBe(before.body);
    expect(await runs.runPush(OWNER, null, ["hon1"], [], undefined, undefined, { ...quote, [OTHER]: { kind: "own" } })).toMatchObject({ ok: true });
    expect(text()).toContain("説明（引用：架空のページ）");
    expect((await row()).body).toContain("説明（引用：架空のページ）");
  });

  it("限定・トーク・消えた素材の画像は、選んでも出せない。理由に素材の題は出さない", async () => {
    await write(["secret1", "talk1", "gone1"].map((id) => figureMarkdown(ofAsset(id), "")).join("\n\n"));
    const answers = Object.fromEntries(["secret1", "talk1", "gone1"].map((id) => [ofAsset(id), { kind: "own" as const }]));
    const r = await runs.runPush(OWNER, null, ["hon1"], [], undefined, undefined, answers);
    expect(r).toMatchObject({ ok: false, imageStops: [{ images: [{ state: "refused" }, { state: "refused" }, { state: "refused" }] }] });
    expect(JSON.stringify(r)).not.toMatch(/限定の題|2026\.1\.1/);
    expect(repo.commits).toBe(0);
  });

  it("サムネイルの URL を HTML で貼っても、素材の公開範囲で見直す", async () => {
    await write('文 <img src="https://r2.example.com/thumbnails/secret1/gallery.webp">');
    expect(await runs.runPush(OWNER, null, ["hon1"], [])).toMatchObject({ ok: false, imageStops: [{ images: [{ state: "refused" }] }] });
  });

  it.each([
    "HTTPS://R2.EXAMPLE.COM/articles/a/secret1/0f.webp",
    "http://r2.example.com/articles/a/secret1/0f-s.webp?x=1",
    "//r2.example.com/./x/../articles//a/secret1/0f.webp",
    "https://r2.example.com/%61rticles/a/secret1/0f%2Ewebp",
    "https:\\\\r2.example.com\\articles\\a\\secret1\\0f.webp",
    "https&#58;//r2.example.com&#x2f;articles/a/secret1/0f.webp",
    "https://r2.example.com/thumbnails/secret1/gallery.webp",
  ])("URL の書き方を変えても見落とさない: %s", async (url) => {
    await write(`文 <img src="${url}">`);
    expect(await runs.runPush(OWNER, null, ["hon1"], [])).toMatchObject({ ok: false, imageStops: [{ images: [{ state: "refused" }] }] });
  });

  it("画像だけの行に無い写真は、そう知らせる。自分で撮ったなら出せて、記録に残る", async () => {
    await write(`> ![](${PHOTO})`, { draft: true });
    expect(await runs.runSiteVisibility(OWNER, "hon1", false)).toMatchObject({ imageStops: [{ images: [{ state: "ask", inline: true }] }] });
    expect(await runs.runSiteVisibility(OWNER, "hon1", false, undefined, undefined, { [PHOTO]: { kind: "own" } })).toMatchObject({ ok: true });
    expect(await db.auditLog.findFirst({ where: { action: "article.visibility" } })).toMatchObject({ metadata: { images: { [PHOTO]: { kind: "own" } } } });
  });

  it("GitHub の側が変わっていて送れなかったら、足した引用元を戻す", async () => {
    await write(figureMarkdown(PHOTO, "説明"), { draft: true });
    repo.files.set("item/hon1.md", "ほかの人が書いた");
    const before = (await row()).body;
    await runs.runSiteVisibility(OWNER, "hon1", false, undefined, undefined, { [PHOTO]: { kind: "quote", source: "架空のページ" } });
    expect(repo.commits).toBe(0);
    expect((await row()).body).toBe(before);
    expect((await row()).draft).toBe(true);
  });

  it("入れたあとで限定にした素材は、公開中の記事の次の push で止まる", async () => {
    await write(figureMarkdown(ofAsset("ok1"), ""));
    expect(await runs.runPush(OWNER, null, ["hon1"], [])).toMatchObject({ ok: true });
    await db.asset.update({ where: { id: "ok1" }, data: { classification: "restricted" } });
    await db.article.updateMany({ data: { title: "変えた題", dirty: true, editedAt: new Date() } });
    expect(await runs.runPush(OWNER, null, ["hon1"], [])).toMatchObject({ ok: false, imageStops: [{}] });
  });

  it("前からある置き場の画像・隠す操作は止めない", async () => {
    await write("![](https://old.example.com/a.jpg)\n\n![](https://r2.example.com/live/x/a.webp)");
    expect(await runs.runPush(OWNER, null, ["hon1"], [])).toMatchObject({ ok: true });
    await db.article.updateMany({ data: { body: figureMarkdown(ofAsset("secret1"), ""), dirty: true, editedAt: new Date() } });
    expect(await runs.runSiteVisibility(OWNER, "hon1", true)).toMatchObject({ ok: true });
    expect(text()).toMatch(/draft: true/);
  });

  it("素材の写しは、見えない・限定・トークなら置く前に断る", async () => {
    await expect(images.placeAssetImage(OWNER, "secret1")).rejects.toThrow(/限定・極秘/);
    await expect(images.placeAssetImage(OWNER, "talk1")).rejects.toThrow(/トーク/);
    await expect(images.placeAssetImage({ ...OWNER, clearance: "internal" }, "secret1")).rejects.toThrow(/見つかりません/);
    expect(put).toEqual([]);
  });
});
