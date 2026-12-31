/**
 * アセット詳細の「記事での参照」を、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openFitanDb, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;

describe.skipIf(!ADMIN_URL)("記事での参照 (ローカル DB)", () => {
  let f: FitanDb;
  let list: typeof import("./articles").listArticleReferencesForAsset;

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_asset_refs");
    ({ listArticleReferencesForAsset: list } = await import("./articles"));
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  const open = { id: "open", title: "写真 1", kind: "image" as const, position: 1 };
  const closed = { id: "closed", title: "写真 2", kind: "image" as const, position: 2 };

  beforeEach(async () => {
    await f.reset();
    await f.db.asset.create({ data: { id: "blog", kind: "text", title: "ブログ", classification: "internal" } });
    await f.db.asset.create({ data: { id: "open", kind: "image", title: "写真 1", classification: "internal" } });
    await f.db.asset.create({ data: { id: "closed", kind: "image", title: "写真 2", classification: "confidential" } });
    for (const id of ["a1", "a2"]) {
      await f.db.article.create({ data: { id, shortId: id, path: `${id}.md`, slug: id, title: id, type: "event", body: "本文。^[1]" } });
    }
    // 公開の記事の出典は、指すアセットが機密でも public
    await f.db.articleSource.createMany({
      data: [
        { articleId: "a1", assetId: "open", status: "applied", sourceNo: 1, classification: "public" },
        { articleId: "a2", assetId: "closed", status: "applied", sourceNo: 1, classification: "public" },
      ],
    });
  });

  const titles = async (clearance: string) =>
    (await list("blog", [open, closed], clearance)).map((r) => [r.article.title, r.sources[0].child?.position]);

  it("写真に付いた記事を親で出す。見えない写真の分は、渡されても出さない", async () => {
    expect(await titles("internal")).toEqual([["a1", 1]]);
    expect(await titles("confidential")).toEqual([["a1", 1], ["a2", 2]]);
    expect(await titles("public")).toEqual([]);
  });

  it("写真が 1 枚だけのブログ (写真の題が本体と同じ) でも、親子の関係から出る", async () => {
    await f.db.asset.create({ data: { id: "one", kind: "text", title: "坂井新奈ブログ「見本」", classification: "internal" } });
    await f.db.asset.create({ data: { id: "one1", kind: "image", title: "坂井新奈ブログ「見本」", classification: "internal" } });
    await f.db.assetRelation.create({ data: { sourceId: "one", targetId: "one1", relationType: "parent_child" } });
    await f.db.articleSource.create({ data: { articleId: "a1", assetId: "one1", status: "applied", sourceNo: 2, classification: "public" } });
    const { getAssetRelations } = await import("./relations");
    const { asSource } = await getAssetRelations("one", "internal");
    const children = asSource.map(({ target: t }, i) => ({ id: t.id, title: t.title, kind: t.kind, position: i + 1 }));
    const refs = await list("one", children, "internal");
    expect(refs.map((r) => [r.article.title, r.sources.map((s) => s.child?.position)])).toEqual([["a1", [1]]]);
  });

  it("写真の画面では、その写真に付いたものだけ", async () => {
    expect((await list("open", [], "confidential")).map((r) => r.article.title)).toEqual(["a1"]);
    expect(await list("blog", [], "confidential")).toEqual([]);
  });
});
