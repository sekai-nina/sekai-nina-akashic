/**
 * コラムの著者の保存を、使い捨ての DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: async () => OWNER }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const others = { og_image: "/og.png", dossier: { id: "d1", items: [1, 2] }, related: ["別の記事"] };

describe.skipIf(!ADMIN_URL)("コラムの著者 (ローカル DB)", () => {
  let f: FitanDb;
  let articles: typeof import("./articles");
  let actions: typeof import("@/app/(main)/articles/[shortId]/edit/actions");
  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "article_author");
    [articles, actions] = await Promise.all([import("./articles"), import("@/app/(main)/articles/[shortId]/edit/actions")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));
  beforeEach(async () => {
    await f.reset();
    const a = { body: "本文\n", dirty: false };
    await f.db.article.createMany({
      data: [
        { ...a, shortId: "old1", path: "column/1.md", title: "前のコラム", type: "column", frontmatterExtra: { author: "甲", author_icon: "/a.webp" } },
        { ...a, shortId: "now1", path: "column/2.md", title: "コラム", type: "column", frontmatterExtra: others },
        { ...a, shortId: "item1", path: "item/1.md", title: "物", type: "item", frontmatterExtra: { ...others, author: "乙", author_icon: "/b.webp" } },
      ],
    });
  });
  const row = (shortId: string) => f.db.article.findUniqueOrThrow({ where: { shortId } });
  const save = async (shortId: string, name: string) => articles.saveArticleAuthor(shortId, (await row(shortId)).updatedAt, name, { id: OWNER.id });
  /** 画面の保存と同じ形で送る */
  const submit = async (shortId: string, over: Record<string, string>) => {
    const a = await row(shortId);
    const form = new FormData();
    for (const [k, v] of Object.entries({ title: a.title, type: a.type!, body: a.body, updatedAt: a.updatedAt.toISOString(), articleSources: "[]", numberedSources: "[]", relatedField: "1", related: "別の記事", stay: "1", ...over })) form.set(k, v);
    return actions.updateArticleAction(shortId, null, form);
  };

  it("選ぶとアイコンも入り、ほかの値は残る。なしにすると 2 つとも消える", async () => {
    expect(await save("now1", " 甲 ")).toMatchObject({ ok: true, changed: true });
    expect(await row("now1")).toMatchObject({ dirty: true, frontmatterExtra: { ...others, author: "甲", author_icon: "/a.webp" } });
    expect(await save("now1", "新しい人")).toMatchObject({ ok: true, changed: true });
    expect((await row("now1")).frontmatterExtra).toEqual({ ...others, author: "新しい人" });
    expect(await save("now1", "")).toMatchObject({ ok: true, changed: true });
    expect((await row("now1")).frontmatterExtra).toEqual(others);
  });

  it("変わらなければ書かず、別の保存が先に入っていれば断る", async () => {
    expect(await save("old1", "甲")).toMatchObject({ ok: true, changed: false });
    expect((await row("old1")).dirty).toBe(false);
    expect(await articles.saveArticleAuthor("old1", new Date(0), "乙", { id: OWNER.id })).toEqual({ ok: false, reason: "conflict" });
  });

  it("画面の保存: 本文と一緒に著者が入る。欄を触らない保存と、コラム以外の保存では著者を変えない", async () => {
    expect(await submit("now1", { body: "直した\n", author: "甲" })).toMatchObject({ saved: true });
    expect(await row("now1")).toMatchObject({ body: "直した\n", frontmatterExtra: { ...others, author: "甲", author_icon: "/a.webp" } });
    expect(await submit("now1", { body: "また直した\n" })).toMatchObject({ saved: true });
    expect((await row("now1")).frontmatterExtra).toMatchObject({ author: "甲", author_icon: "/a.webp" });
    for (const over of [{ body: "直した\n" }, { author: "" }] as Record<string, string>[]) {
      expect(await submit("item1", over)).toMatchObject({ saved: true });
      expect((await row("item1")).frontmatterExtra).toEqual({ ...others, author: "乙", author_icon: "/b.webp" });
    }
  });

  it("push の frontmatter に載る", async () => {
    await save("now1", "甲");
    const r = await articles.renderArticleForPush("now1");
    expect(r).toMatchObject({ ok: true, noAuthor: false, markdown: expect.stringMatching(/author: 甲\n[^]*author_icon: \/a\.webp/) });
    expect(await articles.renderArticleForPush("old1")).toMatchObject({ noAuthor: false });
    await save("now1", "");
    expect(await articles.renderArticleForPush("now1")).toMatchObject({ noAuthor: true });
  });
});
