/**
 * 作業台の「入れない」が、記事の組み立てと保存に効くことを、本番と同じ RLS をかけた実 DB で確かめる。AI は呼ばない。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const me = OWNER as never;
const D = "skip-dossier";
const BLOG = "https://www.hinatazaka46.com/s/official/diary/detail/90001";
const day = (n: number) => new Date(`2026-11-${String(n).padStart(2, "0")}T03:00:00Z`);

describe.skipIf(!ADMIN_URL)("素材の「入れない」(ローカル DB)", () => {
  let f: FitanDb;
  let gen: typeof import("./article-generate");
  let queue: typeof import("./dossier-sync-queue");
  let articles: typeof import("./articles");
  let target: () => Promise<Parameters<typeof import("./article-generate").proposeMerge>[1]>;

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "material_skip");
    const { requireDossierArticleWorkflow } = await import("./dossier-article-workflow");
    [gen, queue, articles] = await Promise.all([import("./article-generate"), import("./dossier-sync-queue"), import("./articles")]);
    target = async () => (await requireDossierArticleWorkflow(me, D, null)).target;
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  beforeEach(async () => {
    await f.reset();
    await f.db.asset.createMany({
      data: [
        { id: "s_img", kind: "image", title: "見本のブログ (1/1)", classification: "public", canonicalDate: day(1) },
        { id: "s_text", kind: "text", title: "見本のブログ", classification: "public", canonicalDate: day(1) },
        { id: "s_memo", kind: "text", title: "見本の別のブログ", classification: "public", canonicalDate: day(2) },
      ],
    });
    await f.db.sourceRecord.createMany({
      data: [
        { assetId: "s_img", sourceKind: "url", title: "見本", url: BLOG },
        { assetId: "s_text", sourceKind: "url", title: "見本", url: BLOG },
        { assetId: "s_memo", sourceKind: "url", title: "別の見本", url: `${BLOG}2` },
      ],
    });
    await f.db.assetText.createMany({
      data: ["s_text", "s_memo"].map((assetId) => ({ assetId, textType: "body" as const, content: `${assetId} の本文`, normalizedContent: assetId })),
    });
    await f.db.dossier.create({ data: { id: D, ownerId: OWNER.id, title: "見本", classification: "internal", articleTemplate: "attribute" } });
    await f.db.article.create({
      data: { id: "s_article", shortId: "skipart", path: "attribute/skip.md", title: "見本", type: "attribute", body: "- 見本\n", dossierId: D, githubSha: "x", materialsSyncedAt: day(10) },
    });
  });
  const add = (id: string, assetId: string, patch: { note?: string; excerpt?: string } = {}) =>
    f.db.dossierItem.create({ data: { id, dossierId: D, assetId, createdAt: day(20), ...patch } });
  const propose = async () => gen.proposeMerge(me, await target(), { manual: true });
  /** `getDossierMaterialState` は 1 回の描画で覚える作りだが、ここではそのまま引き直す */
  const state = async () => {
    const s = await queue.getDossierMaterialState(me, D);
    return [s.clips.map((c) => c.itemId).sort(), s.skipped.map((c) => c.itemId).sort()];
  };

  it("画像を「入れない」にすると、そのブログの本文も素材に出てこない。戻すと出る", async () => {
    await add("i_img", "s_img");
    await add("i_memo", "s_memo");
    const materials = async () => {
      const r = await propose();
      return r.ok ? r.proposal.newSources.map((s) => s.material).join("\n") : r.error;
    };
    expect(await materials()).toContain("s_text の本文");
    expect(await queue.setMaterialSkipped(me, D, "i_img", true)).toBe(true);
    const after = await materials();
    expect(after).not.toContain("s_text の本文");
    expect(after).toContain("s_memo の本文");
    expect(await queue.setMaterialSkipped(me, D, "i_img", false)).toBe(true);
    expect(await materials()).toContain("s_text の本文");
  });

  it("本文だけを「入れない」にすると、残した画像に本文は付いてこない", async () => {
    await add("i_img", "s_img");
    await add("i_text", "s_text");
    await queue.setMaterialSkipped(me, D, "i_text", true);
    const r = await propose();
    expect(r.ok && r.proposal.newSources).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain("s_text の本文");
  });

  it("使わずに保存した素材は「入れない」に移り、戻せばまた入れられる", async () => {
    await add("i_img", "s_img");
    await add("i_memo", "s_memo", { excerpt: "見本の抜粋" });
    const p = await propose();
    if (!p.ok) throw new Error(p.error);
    const no = p.proposal.newSources.find((s) => s.material.includes("見本の抜粋"))!.sourceNo;
    const saved = await gen.saveMerge(me, await target(), p.proposal.digest, `- 見本^[${no}]\n`);
    expect(saved).toMatchObject({ ok: true, sources: 1, excluded: 1 });
    expect(await state()).toEqual([[], ["i_img"]]);
    await queue.setMaterialSkipped(me, D, "i_img", false);
    expect(await state()).toEqual([["i_img"], []]);
    expect(JSON.stringify(await propose())).toContain("s_text の本文");
  });

  it("載っている素材へのメモも、使わずに保存したら戻せる。戻すと素材に出て、使って保存すると片付く", async () => {
    await f.db.articleSource.create({ data: { articleId: "s_article", assetId: "s_memo", sourceNo: 1, status: "applied", label: "別の見本", url: `${BLOG}2`, classification: "public" } });
    await f.db.article.update({ where: { id: "s_article" }, data: { body: "- 見本^[1]\n" } });
    await add("i_note", "s_memo", { note: "見本のメモ" });
    const first = await propose();
    if (!first.ok) throw new Error(first.error);
    expect(first.proposal.newSources).toMatchObject([{ existing: true, base: 1 }]);
    expect(await gen.saveMerge(me, await target(), first.proposal.digest, "- 見本^[1]\n")).toMatchObject({ ok: true, excluded: 1 });
    expect(await state()).toEqual([[], ["i_note"]]);

    await queue.setMaterialSkipped(me, D, "i_note", false);
    expect(await state()).toEqual([["i_note"], []]);
    const again = await propose();
    if (!again.ok) throw new Error(again.error);
    expect(again.proposal.newSources[0].material).toContain("見本のメモ");
    expect(await gen.saveMerge(me, await target(), again.proposal.digest, "- 見本^[1]\n- 足した文^[1]\n")).toMatchObject({ ok: true, excluded: 0 });
    expect(await state()).toEqual([[], []]);
    expect((await f.db.dossier.findUniqueOrThrow({ where: { id: D } })).articleExclusions).toEqual([]);
  });

  it("「サイトに出す」は、あとから隠した記事・まだ出していない記事を公開しない", async () => {
    for (const data of [{ draft: true, githubSha: "x" }, { draft: false, githubSha: null }]) {
      await f.db.article.update({ where: { id: "s_article" }, data });
      expect(await articles.setArticleSiteVisibility("skipart", false, { id: OWNER.id }, undefined, undefined, undefined, true)).toEqual({ ok: false, reason: "not_public" });
      expect(await f.db.article.findUniqueOrThrow({ where: { id: "s_article" } })).toMatchObject(data);
    }
  });
});
