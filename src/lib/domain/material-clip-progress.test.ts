import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => {
  const tx = {
    dataSource: { findUnique: vi.fn(), findMany: vi.fn() },
    materialClipStatus: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    clipViewpointMark: { findMany: vi.fn(async () => []) },
    asset: { findMany: vi.fn(), findUnique: vi.fn() },
    article: { findMany: vi.fn() }, $queryRaw: vi.fn(), $executeRaw: vi.fn(),
  };
  return {
    tx, withClearance: vi.fn(), withSession: vi.fn(), derived: vi.fn(), derive: vi.fn(), authors: vi.fn(), mentions: vi.fn(), audit: vi.fn(),
    // URL → 本文アセット (#429)。既定は空 (= 本文アセットの無い URL はそのままキー)
    texts: new Map<string, { id: string; title: string }>(),
    assetIds: [] as { id: string }[],
  };
});
vi.mock("@/lib/db", () => ({ withClearance: mocks.withClearance, withSession: mocks.withSession }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
vi.mock("./coverage", async () => {
  // DB を開かず、素材の導出結果とソース条件を差し替える。
  const { Prisma } = await import("@prisma/client");
  return {
    getDerivedItems: mocks.derived, deriveItems: mocks.derive,
    toDateOnlyString: (d: Date | null) => d?.toISOString().slice(0, 10) ?? null,
    TALK_DAY_SQL: Prisma.sql`(((a."canonicalDate" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date)`,
    talkDaysSql: () => Prisma.sql`TRUE`,
    sourcePatternConds: () => [],
    assetFromSourceSql: () => Prisma.sql`TRUE`,
  };
});
vi.mock("./coverage-items", () => ({ getSourceAuthorKeys: mocks.authors, getSourceMentionKeys: mocks.mentions }));
vi.mock("./audit", () => ({ logAudit: mocks.audit }));

import { findMaterialClipProgressForAsset, listCountedMaterials, setMaterialClipProgress } from "./material-clip-progress";
const user = { id: "user", clearance: "internal" };
const source = {
  id: "blog-source", key: "blog", itemRule: "blog_url", publisherPattern: "公式ブログ%", titlePattern: null, classification: "internal",
};
const url = "https://blog.test/1";
const a = {
  id: "a1", kind: "text", title: "ブログ", classification: "internal", canonicalDate: new Date("2026-10-15T15:00:00Z"),
  sourceRecords: [
    { url, title: "ブログ", publisher: "公式ブログ", classification: "internal" },
    { url, title: "ブログ画像", publisher: "公式ブログ", classification: "internal" },
  ],
};
const item = (key: string, date = "2026-10-16") => ({ itemKey: key, itemDate: new Date(`${date}T00:00:00Z`), itemTitle: key });

/** 生 SQL に埋めた配列 (URL・アセット id) を取り出す */
const arraysOf = (values: unknown[]): string[][] => values.flatMap((v) =>
  Array.isArray(v) ? [v as string[]]
    : v && typeof v === "object" && "values" in v ? arraysOf((v as { values: unknown[] }).values) : []);
/** $queryRaw を SQL の種類で振り分ける。URL → 本文アセット・本文アセット → URL・アセット id の 3 種 */
function fakeQueryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
  const sql = strings.join("?");
  const [list = []] = arraysOf(values);
  if (sql.includes("array_agg")) {
    return Promise.resolve(list.map((u) => ({ url: u, textId: mocks.texts.get(u)?.id ?? null, textTitle: mocks.texts.get(u)?.title ?? null })));
  }
  if (sql.includes("SELECT DISTINCT sr.url")) {
    return Promise.resolve([...mocks.texts].filter(([, t]) => list.includes(t.id)).map(([u]) => ({ url: u })));
  }
  return Promise.resolve(mocks.assetIds);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.withClearance.mockImplementation(async (_clearance, fn) => fn(mocks.tx));
  mocks.withSession.mockImplementation(async (_user, fn) => fn(mocks.tx));
  mocks.tx.dataSource.findUnique.mockResolvedValue(source);
  mocks.tx.dataSource.findMany.mockResolvedValue([source]);
  mocks.tx.materialClipStatus.findMany.mockResolvedValue([]);
  mocks.tx.materialClipStatus.findUnique.mockResolvedValue(null);
  mocks.tx.materialClipStatus.upsert.mockResolvedValue({ id: "status" });
  mocks.tx.asset.findMany.mockResolvedValue([a]);
  mocks.tx.asset.findUnique.mockResolvedValue(a);
  mocks.texts.clear();
  mocks.assetIds = [{ id: "a1" }];
  mocks.tx.$queryRaw.mockImplementation(fakeQueryRaw);
  mocks.derived.mockResolvedValue([item(url)]);
  mocks.derive.mockImplementation(async (_tx, _source, opts?: { onlyKeys?: string[] }) =>
    (opts?.onlyKeys ?? [url]).filter((k) => k === url).map((k) => item(k)));
  mocks.authors.mockResolvedValue([url]);
  mocks.mentions.mockResolvedValue([]);
});

describe("数えに入る素材", () => {
  it("ソース全体は導出せず、本人著と言及のキーだけを引く。印の状態は見ない", async () => {
    mocks.mentions.mockResolvedValue(["mention"]);
    expect((await listCountedMaterials("internal", "blog")).map((i) => i.itemKey)).toEqual([url]);
    expect(mocks.derived).not.toHaveBeenCalled();
    expect(mocks.derive).toHaveBeenCalledTimes(1);
    expect(new Set(mocks.derive.mock.calls[0][2].onlyKeys)).toEqual(new Set([url, "mention"]));
    expect(mocks.tx.materialClipStatus.findMany).not.toHaveBeenCalled();
  });
  it("収集元が無い・見えないときは空", async () => {
    mocks.tx.dataSource.findUnique.mockResolvedValue(null);
    expect(await listCountedMaterials("internal", "blog")).toEqual([]);
  });
});

describe("素材のクリップ進捗の保存", () => {
  it("済は対象にも含める。済の解除では手動対象を上書きしない", async () => {
    await setMaterialClipProgress(user, "blog", url, true);
    expect(mocks.tx.materialClipStatus.upsert.mock.calls[0][0].create).toMatchObject({
      dataSourceKey: "blog", itemKey: url, done: true, included: true, classification: "internal", updatedById: "user",
    });
    await setMaterialClipProgress(user, "blog", url, false);
    expect(mocks.tx.materialClipStatus.upsert.mock.calls[1][0].update).toEqual({
      done: false, classification: "internal", updatedById: "user",
    });
  });
  it("導出できないキー・存在しないソースに書き込まない", async () => {
    mocks.derive.mockResolvedValue([]);
    await expect(setMaterialClipProgress(user, "blog", "forged", true)).rejects.toThrow("素材が見つかりません");
    await expect(setMaterialClipProgress(user, "forged", url, true)).rejects.toThrow("不正");
    expect(mocks.tx.materialClipStatus.upsert).not.toHaveBeenCalled();
  });
  it("アセットの機密を継承し、操作者より高い機密では書かない", async () => {
    mocks.tx.asset.findMany.mockResolvedValue([{ ...a, classification: "confidential" }]);
    await expect(setMaterialClipProgress(user, "blog", url, true)).rejects.toThrow("insufficient clearance");
    expect(mocks.tx.materialClipStatus.upsert).not.toHaveBeenCalled();
  });
});

it("アセット詳細も同じ JST 日付で状態を逆引きする", async () => {
  mocks.tx.dataSource.findMany.mockResolvedValue([{ ...source, key: "talk", itemRule: "talk_date" }]);
  mocks.tx.materialClipStatus.findMany.mockResolvedValue([{ dataSourceKey: "talk", itemKey: "2026-10-16", updatedAt: new Date("2026-10-17T00:00:00Z") }]);
  expect(await findMaterialClipProgressForAsset("a1", "internal")).toMatchObject([
    { sourceKey: "talk", itemKey: "2026-10-16", done: { material: "2026-10-17T00:00:00.000Z" } },
  ]);
});


it("同じ素材の状態を読む前にトランザクション内で排他する", async () => {
  await setMaterialClipProgress(user, "blog", url, true);
  expect(mocks.tx.$executeRaw).toHaveBeenCalledOnce();
  const [parts, key] = mocks.tx.$executeRaw.mock.calls[0];
  expect(parts.join("?")).toContain("pg_advisory_xact_lock(hashtextextended(");
  expect(key).toBe(JSON.stringify(["blog", url]));
  expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.derive.mock.invocationCallOrder[0]);
  expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.tx.materialClipStatus.findUnique.mock.invocationCallOrder[0]);
});

it("見えない共有状態との競合は、内部のエラー情報を出さず権限エラーにする", async () => {
  mocks.tx.materialClipStatus.upsert.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("private details", { code: "P2002", clientVersion: "test" }));
  await expect(setMaterialClipProgress(user, "blog", url, true)).rejects.toThrow("現在の閲覧範囲では、この素材の共有進捗を更新できません");
  expect(mocks.audit).not.toHaveBeenCalled();
});

it("出典レコードのないラジオ録音も保存時の機密継承に含める", async () => {
  const radioSource = { ...source, key: "radio", itemRule: "manual", publisherPattern: null };
  mocks.tx.dataSource.findUnique.mockResolvedValue(radioSource);
  mocks.tx.article.findMany.mockResolvedValue([{
    shortId: "radio1", title: "【1年目】ラジオ出演一覧",
    body: "| # | 放送日 | 番組名 |\n| --- | --- | --- |\n| 1 | 2026/10/16 | OH!MY CHANNEL! |",
  }]);
  mocks.tx.asset.findMany.mockResolvedValue([{ ...a, title: "OH!MY CHANNEL! 録音", sourceRecords: [], classification: "confidential" }]);
  await setMaterialClipProgress({ ...user, clearance: "restricted" }, "radio", "radio1:1", true);
  expect(mocks.tx.materialClipStatus.upsert.mock.calls[0][0].create).toMatchObject({ classification: "confidential" });
});

describe("URL 系の素材は本文アセットごとに数える (#429)", () => {
  const amazon = "https://www.amazon.test/dp/1";
  const x = "https://x.test/status/1";
  const magazine = { ...source, key: "magazine", itemRule: "source_url", publisherPattern: "EX大衆%" };
  const issue = {
    ...a, id: "t1", title: "EX大衆 2026年7月号",
    sourceRecords: [
      { url: null, title: "EX大衆 2026年7月号", publisher: "EX大衆" },
      { url: x, title: "EX大衆 X 6/17 画像", publisher: "EX大衆" },
      { url: amazon, title: "EX大衆 2026年7月号", publisher: "EX大衆" },
    ],
  };
  beforeEach(() => {
    mocks.tx.dataSource.findUnique.mockResolvedValue(magazine);
    mocks.tx.dataSource.findMany.mockResolvedValue([magazine]);
    mocks.texts.set(x, { id: "t1", title: "EX大衆 2026年7月号" }).set(amazon, { id: "t1", title: "EX大衆 2026年7月号" });
    mocks.assetIds = [{ id: "t1" }];
    mocks.tx.asset.findMany.mockResolvedValue([issue]);
    mocks.tx.asset.findUnique.mockResolvedValue(issue);
    const dates: Record<string, string> = { [x]: "2026-06-17", [amazon]: "2026-06-15" };
    mocks.derive.mockImplementation(async (_tx, _source, opts?: { onlyKeys?: string[] }) =>
      (opts?.onlyKeys ?? []).filter((k) => dates[k]).map((k) => item(k, dates[k])));
    mocks.authors.mockResolvedValue([]);
  });

  it("1 冊に URL が 2 つあっても 1 件。言及が片方の URL だけでも、もう片方の日付を含める", async () => {
    mocks.mentions.mockResolvedValue([x]);
    expect(await listCountedMaterials("internal", "magazine")).toEqual([
      { itemKey: "asset:t1", title: "EX大衆 2026年7月号", itemDate: "2026-06-15", assets: ["t1"], kinds: { text: 1 } },
    ]);
  });
  it("本文アセットの無い URL (インスタ・動画) は URL のまま", async () => {
    mocks.texts.clear();
    mocks.mentions.mockResolvedValue([x, amazon]);
    const result = await listCountedMaterials("internal", "magazine");
    expect(result.map((i) => i.itemKey).sort()).toEqual([amazon, x].sort());
  });
  it("本文アセットのキーで保存し、導出できない本文アセットのキーには書かない", async () => {
    await setMaterialClipProgress(user, "magazine", "asset:t1", true);
    expect(mocks.tx.materialClipStatus.upsert.mock.calls[0][0].create).toMatchObject({ itemKey: "asset:t1", done: true });
    await expect(setMaterialClipProgress(user, "magazine", "asset:forged", true)).rejects.toThrow("素材が見つかりません");
    // URL のキーは、本文アセットに属するなら受け付けない (2 重に数えないため)
    await expect(setMaterialClipProgress(user, "magazine", amazon, true)).rejects.toThrow("素材が見つかりません");
  });
  it("ページ画像は同じ URL の本文アセットに含め、そのクリップも同じ 1 件に数える", async () => {
    const page = { ...issue, id: "img1", kind: "image", title: "p1", sourceRecords: [{ url: x, title: "EX大衆 X 6/17 画像", publisher: "EX大衆" }] };
    mocks.assetIds = [{ id: "img1" }, { id: "t1" }];
    mocks.tx.asset.findMany.mockResolvedValue([page, issue]);
    mocks.mentions.mockResolvedValue([x]);
    expect(await listCountedMaterials("internal", "magazine")).toMatchObject([{ itemKey: "asset:t1", assets: ["img1", "t1"], kinds: { image: 1, text: 1 } }]);
  });
  it("アセット詳細もボタンは 1 つ", async () => {
    mocks.tx.materialClipStatus.findMany.mockResolvedValue([{ dataSourceKey: "magazine", itemKey: "asset:t1", updatedAt: new Date("2026-10-17T00:00:00Z") }]);
    expect(await findMaterialClipProgressForAsset("t1", "internal")).toEqual([
      { sourceKey: "magazine", itemKey: "asset:t1", itemDate: null, itemTitle: "EX大衆 2026年7月号", done: { material: "2026-10-17T00:00:00.000Z" } },
    ]);
  });
});
