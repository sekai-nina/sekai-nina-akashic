/**
 * 辞典の保存と、サイトに渡す形 (`listPublicEntries`) を、本番と同じ RLS をかけた実 DB で確かめる。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openFitanDb, type FitanDb } from "@/test/fitan-db";

vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/drive", () => ({ backupAssetToDrive: async () => {}, backupTextToDrive: async () => {}, isDriveEnabled: () => false, getDriveFileMeta: async () => null }));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const TALK = "トークだけの文";

describe.skipIf(!ADMIN_URL)("辞典 (ローカル DB)", () => {
  let f: FitanDb;
  let d: typeof import("./dictionary");
  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "dictionary_domain");
    d = await import("./dictionary");
  }, 180_000);
  afterAll(async () => void (await f?.close()));
  beforeEach(async () => {
    await f.reset();
    await f.db.asset.createMany({
      data: [
        { id: "blog", kind: "text", title: "見本のブログ", classification: "internal" },
        { id: "talk", kind: "text", title: "見本のトーク", classification: "internal" },
      ],
    });
    await f.db.sourceRecord.create({ data: { assetId: "blog", sourceKind: "other", url: "https://www.hinatazaka46.com/s/official/diary/detail/1" } });
    await f.db.dictionaryEntry.create({ data: { id: "w", shortId: "w0001", kind: "coinage", headword: "◯どめまして", patterns: ["どめまして", ".どめ"], meaning: "いち", published: true } });
    await f.db.dictionaryExample.createMany({
      data: [
        { id: "x1", entryId: "w", assetId: "blog", text: "にどめまして" },
        { id: "x2", entryId: "w", assetId: "talk", text: TALK },
      ],
    });
  });
  const publicEntry = async () => (await d.listPublicEntries("internal"))[0];
  const texts = (s: { text: string; examples: { text: string }[] } | null) => s && [s.text, ...s.examples.map((x) => x.text)];

  it("欄を足しただけの項目は、今までの欄がそのまま。語釈は意味 1 つ", async () => {
    const e = await publicEntry();
    expect(e).toMatchObject({ meaning: "いち", partOfSpeech: null, supplement: null, readingUnconfirmed: false, symbolName: null, aliases: ["どめまして"] });
    expect(e.senses.map(texts)).toEqual([["いち", "にどめまして"]]);
    expect(e.senses[0].examples).toEqual(e.examples);
  });

  it("②・補説に付けた使用例は分かれる。どこに付けても、トークの文は出ない", async () => {
    const cur = (await d.getEntry("internal", "w"))!;
    await d.saveEntry(MEMBER, "w", { ...cur, moreSenses: [{ id: "s2", text: " に " }, { id: "s3", text: " " }], supplement: "ほそく", partOfSpeech: " 感動詞 ", aliases: ["にどめまして", "◯どめまして", "にどめまして"], symbolName: "", readingUnconfirmed: true });
    for (const place of [null, "s2", "supplement"]) {
      await d.placeExample(MEMBER, "w", "x1", place);
      await d.placeExample(MEMBER, "w", "x2", place);
      const e = await publicEntry();
      expect([...e.senses.map(texts), texts(e.supplement)]).toEqual([null, "s2", "supplement"].map((p, i) => [["いち", "に", "ほそく"][i], ...(p === place ? ["にどめまして"] : [])]));
      expect(JSON.stringify(e)).not.toContain(TALK);
    }
    expect(await publicEntry()).toMatchObject({ meaning: "いち", partOfSpeech: "感動詞", aliases: ["どめまして", "にどめまして"], symbolName: null, readingUnconfirmed: true });
    // もう無い語釈には付けられない。語釈を消すと、使用例は①で出る
    await expect(d.placeExample(MEMBER, "w", "x1", "s3")).rejects.toThrow("もうありません");
    await d.placeExample(MEMBER, "w", "x1", "s2");
    await d.saveEntry(MEMBER, "w", { ...(await d.getEntry("internal", "w"))!, moreSenses: [] });
    expect((await publicEntry()).senses.map(texts)).toEqual([["いち", "にどめまして"]]);
  });

  it("補説を消して別の補説を書いても、①に移った使用例は付いてこない", async () => {
    const save = async (supplement: string) => d.saveEntry(MEMBER, "w", { ...(await d.getEntry("internal", "w"))!, supplement });
    await save("まえ");
    await d.placeExample(MEMBER, "w", "x1", "supplement");
    await save("");
    await save("べつ");
    const e = await publicEntry();
    expect([texts(e.senses[0]), texts(e.supplement)]).toEqual([["いち", "にどめまして"], ["べつ"]]);
  });

  it("①が空のまま②は保存できない", async () => {
    const cur = (await d.getEntry("internal", "w"))!;
    await expect(d.saveEntry(MEMBER, "w", { ...cur, meaning: " ", moreSenses: [{ id: "s2", text: "に" }] })).rejects.toThrow("①の語釈が空");
  });

  it("種類は付けなくてよい。手で足した語は種類なし、候補から採った語は候補の種類になる", async () => {
    await d.saveEntry(MEMBER, "w", { ...(await d.getEntry("internal", "w"))!, kind: null });
    expect(await publicEntry()).toMatchObject({ kind: null, headword: "◯どめまして" });
    const kindOf = async (id: string) => (await f.db.dictionaryEntry.findUniqueOrThrow({ where: { id } })).kind;
    expect(await kindOf(await d.addTerm(MEMBER, "ぽわんぽわん"))).toBeNull();
    expect(await kindOf(await d.addTerm(MEMBER, "♡"))).toBe("symbol");
    const candidate = (id: string, kind: "coinage" | null) =>
      f.db.wordCandidate.create({ data: { id, term: id, pattern: id, kind, score: 1, count: 3, docCount: 2, otherCount: 0, otherMembers: 0, computedAt: new Date() } });
    await candidate("もちもち", "coinage");
    await candidate("ふわふわ", null);
    expect(await kindOf(await d.adoptCandidate(MEMBER, "もちもち"))).toBe("coinage");
    expect(await kindOf(await d.addTerm(MEMBER, "ふわふわ"))).toBeNull();
  });

  it("使用例は、足すときに付ける先を選べる", async () => {
    await f.db.dictionaryEntry.update({ where: { id: "w" }, data: { moreSenses: [{ id: "s2", text: "に" }] } });
    await d.addManualExample(MEMBER, "w", { type: "other", url: null, sec: null, date: null, source: "見本の雑誌", text: "手で", senseId: "s2" });
    await d.toggleExample(MEMBER, "w", { assetId: "blog", text: "さんどめまして", at: null, senseId: "s2" }, true);
    expect((await publicEntry()).senses.map(texts)).toEqual([["いち", "にどめまして"], ["に", "手で", "さんどめまして"]]);
  });
});
