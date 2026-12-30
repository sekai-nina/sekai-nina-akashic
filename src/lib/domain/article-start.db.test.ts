/**
 * 白紙から書いた記事の最初の保存を、本番と同じ RLS をかけた実 DB で確かめる (公開リポジトリだけ偽物)。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const me = OWNER as never;
const ID = `n${"a1".repeat(12)}`;

describe.skipIf(!ADMIN_URL)("白紙から書いた記事の最初の保存 (ローカル DB)", () => {
  let f: FitanDb;
  let startArticle: typeof import("./article-start").startArticle;
  const input = { id: ID, template: "column" as const, title: "見本のコラム", body: "一段落目。  \n改行した行。^[3]\n\n## 見出し\n\n二段落目。" };

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_article_start");
    ({ startArticle } = await import("./article-start"));
  }, 180_000);
  afterAll(async () => void (await f?.close()));
  beforeEach(async () => {
    await f.reset();
    await f.db.article.deleteMany({});
  });

  it("企画と、非公開で確認済みのコラムができる。書いた本文は 1 字も変わらない", async () => {
    const r = await startArticle(me, input);
    expect(r).toMatchObject({ ok: true, dossierId: ID, existing: false });
    const a = await f.db.article.findFirstOrThrow({ where: { dossierId: ID } });
    expect(a).toMatchObject({ type: "column", title: "見本のコラム", draft: true, needsReview: false, githubSha: null, path: "column/見本のコラム.md" });
    expect(a.body).toBe(`${input.body}\n`);
    expect(await f.db.dossier.findUniqueOrThrow({ where: { id: ID } })).toMatchObject({ articleTemplate: "column", viewMode: "private", ownerId: OWNER.id });
  });

  it("同じ書きかけを 2 回保存しても、企画も記事も 1 つ。あとの本文は書かずに知らせる", async () => {
    await startArticle(me, input);
    const again = await startArticle(me, { ...input, body: "書き足した本文" });
    expect(again).toMatchObject({ ok: true, existing: true });
    expect(await f.db.article.count({ where: { dossierId: ID } })).toBe(1);
    expect((await f.db.article.findFirstOrThrow({ where: { dossierId: ID } })).body).toBe(`${input.body}\n`);
  });

  it("前の保存の途中で、題を変えてもう一度保存しても、記事は 1 つ。書きかけは残すよう返す", async () => {
    const rs = await Promise.all([startArticle(me, input), startArticle(me, { ...input, title: "題を変えた" })]);
    expect(rs.filter((r) => r.ok && !r.existing)).toHaveLength(1);
    for (const r of rs) if (!r.ok) expect(r.error).toContain("前の保存がまだ終わっていません");
    expect(await f.db.dossier.count({ where: { id: ID } })).toBe(1);
    expect(await f.db.article.count()).toBe(1);
  });

  it("途中で落ちて企画だけ残っていたら、しばらくあとの保存が引き継ぐ", async () => {
    await f.db.dossier.create({ data: { id: ID, ownerId: OWNER.id, title: "前の題", classification: "internal" } });
    expect(await startArticle(me, input)).toMatchObject({ ok: false });
    await f.db.$executeRaw`UPDATE "Dossier" SET "updatedAt" = now() - interval '10 minutes' WHERE "id" = ${ID}`;
    expect(await startArticle(me, input)).toMatchObject({ ok: true, existing: false });
    expect(await f.db.dossier.findUniqueOrThrow({ where: { id: ID } })).toMatchObject({ title: "見本のコラム", articleTemplate: "column" });
  });

  it("同じ名前の記事があって作れないとき、空の企画を残さない。題を変えれば保存できる", async () => {
    await startArticle(me, { ...input, id: `n${"b2".repeat(12)}` });
    const before = await f.db.dossier.count();
    expect(await startArticle(me, input)).toMatchObject({ ok: false, error: expect.stringContaining("同じ名前の記事") });
    expect(await f.db.dossier.count()).toBe(before);
    expect(await startArticle(me, { ...input, title: "別の題" })).toMatchObject({ ok: true, existing: false });
  });

  it("人の企画の ID では保存できない", async () => {
    await f.db.dossier.create({ data: { id: ID, ownerId: OWNER.id, title: "ほかの人の企画", classification: "internal" } });
    await expect(startArticle(MEMBER as never, input)).rejects.toThrow("保存できませんでした");
    expect(await f.db.article.count()).toBe(0);
  });

  it("機械が本文を組む種類では作れない (書いた本文が使われないため)", async () => {
    await expect(startArticle(me, { ...input, template: "quote_blog" })).rejects.toThrow("新しい企画");
    expect(await f.db.dossier.count({ where: { id: ID } })).toBe(0);
  });
});
