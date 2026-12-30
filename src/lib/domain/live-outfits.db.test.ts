/**
 * ライブの衣装ごとの絵と曲を、本番と同じ RLS をかけた実 DB で確かめる (画像の生成と R2 だけ偽物)。
 * 動かし方は `src/lib/fitan/fitan.db.test.ts` と同じ (`FITAN_TEST_DATABASE_URL`)。
 */
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { songsVersion, type OutfitSong } from "@/lib/live/outfits";
import { MEMBER, openFitanDb, OWNER, type FitanDb } from "@/test/fitan-db";

const sent = vi.hoisted(() => [] as { keyPrefix: string; layout: string; basePrompt: string; photos: { filename: string }[] }[]);
const onGenerate = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }));
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f, revalidateTag: () => {}, revalidatePath: () => {}, updateTag: () => {} }));
vi.mock("@/lib/r2/videos", async (original) => ({ ...(await original<object>()), signPlaybackUrl: async (key: string) => `https://signed.example.com/${key}`, readPlaybackImage: async () => sharp({ create: { width: 300, height: 450, channels: 3, background: "#4060a0" } }).webp().toBuffer() }));
vi.mock("@/lib/meetgreet/sketch", async (original) => ({
  ...(await original<object>()),
  generateSketches: async (input: (typeof sent)[number]) => (sent.push(input), await onGenerate.run?.(), [{ key: `${input.keyPrefix}${sent.length}-0.png`, url: "u" }]),
}));

const ADMIN_URL = process.env.FITAN_TEST_DATABASE_URL;
const me = MEMBER as never;
const D = "2026-11-03";

describe.skipIf(!ADMIN_URL)("ライブの衣装ごとの絵と曲 (ローカル DB)", () => {
  let f: FitanDb;
  let o: typeof import("./live-outfits");
  let frames: typeof import("./live-frames");
  let lib: typeof import("@/lib/db");

  beforeAll(async () => {
    f = await openFitanDb(ADMIN_URL!, "fitan_live_outfits");
    [o, frames, lib] = await Promise.all([import("./live-outfits"), import("./live-frames"), import("@/lib/db")]);
  }, 180_000);
  afterAll(async () => void (await f?.close()));

  beforeEach(async () => {
    await f.reset();
    sent.length = 0;
    await f.db.song.deleteMany({ where: { id: { startsWith: "s-" } } });
    await f.db.song.createMany({ data: ["曲0", "曲1", "曲2", "曲3", "コマなし"].map((t) => ({ id: `s-${t}`, title: t, normalizedTitle: t })) });
    for (const [id, classification] of [["live", "internal"], ["himitsu", "confidential"]] as const) {
      await f.db.dossier.create({ data: { id: `d-${id}`, title: id, ownerId: OWNER.id, classification: "internal", viewMode: "clearance", editMode: "clearance" } });
      await f.db.live.create({ data: { id, name: `見本 ${id}`, classification, dossierId: `d-${id}`, createdById: OWNER.id, performances: { create: { id: `p-${id}`, date: D, sortOrder: 0 } } } });
      // 衣装 1 = 曲0・曲1、2 = 曲2、3 = 曲3
      await f.db.liveFrame.createMany({
        data: [1, 1, 2, 3].map((outfit, i) => ({ id: `${id}-${i}`, liveId: id, date: D, atMs: i * 1000, song: `曲${i}`, outfit, sortOrder: i, rect: { x: 0, y: 0, w: 1, h: 1 }, cropKey: `live-frames/${id}/${i}-crop.webp`, fullKey: `live-frames/${id}/${i}-full.webp` })),
      });
    }
    await f.db.liveSetlistItem.createMany({ data: ["曲0", "コマなし", "曲2"].map((t, position) => ({ liveId: "live", performanceId: "p-live", songId: `s-${t}`, position, participated: true })) });
  });

  const list = () => o.listOutfits(me, "live");
  const live = () => f.db.live.findUniqueOrThrow({ where: { id: "live" } });
  const shown = async () => {
    const { outfits, songs } = await list();
    return songs.map((s) => `${s.title}:${outfits.find((x) => x.id === s.outfitId)?.no ?? "?"}`);
  };
  const plain = (songs: OutfitSong[]) => songs.map(({ outfitId, date, label, title, unsure }) => ({ outfitId, date, label, title, unsure }));
  const save = async (check?: string) => {
    const { songs } = await list();
    await o.saveOutfitSongs(me, "live", { songs: plain(songs), seen: songsVersion(songs), check });
  };

  it("RLS: 親のライブの機密に従い、上の機密のライブには読みも書きもできない", async () => {
    await o.startOutfits(me, "live");
    await o.startOutfits(OWNER as never, "himitsu");
    const count = (c: string) => lib.withClearance(c, async (tx) => [await tx.liveOutfit.count(), await tx.liveOutfitSong.count()]);
    expect([await lib.prisma.liveOutfit.count(), await lib.prisma.liveOutfitSong.count()]).toEqual([0, 0]);
    expect([await count("public"), await count("internal"), await count("restricted")]).toEqual([[0, 0], [3, 5], [6, 9]]);
    await expect(o.addOutfit(me, "himitsu")).rejects.toThrow("見つかりません");
    await expect(lib.withClearance("internal", (tx) => tx.liveOutfit.create({ data: { liveId: "himitsu", sortOrder: 9 } }))).rejects.toThrow(/row-level security/);
    await expect(lib.withClearance("internal", (tx) => tx.liveOutfitSong.create({ data: { liveId: "himitsu", date: D, position: 9, title: "x" } }))).rejects.toThrow(/row-level security/);
  });

  it("コマから衣装と曲の下書きを作る。2 度押しても増えない。確定にも「確かめた」にもしない", async () => {
    expect(await o.startOutfits(me, "live")).toEqual({ created: 3, songs: 5 });
    expect(await o.startOutfits(me, "live")).toEqual({ created: 0, songs: 0 });
    expect(await shown()).toEqual(["曲0:1", "曲1:1", "コマなし:?", "曲2:2", "曲3:3"]);
    const { outfits } = await list();
    expect(outfits.map((x) => [x.no, x.name, x.sketchKey, x.songsChecked])).toEqual([[1, "", null, false], [2, "", null, false], [3, "", null, false]]);
    expect((await frames.listFrameRefs(me, "live")).loose).toBe(false);
  });

  it("並べ替え・まとめる・分けるで、絵と曲が正しい衣装に付いたまま", async () => {
    await o.startOutfits(me, "live");
    const [a, b, c] = (await list()).outfits.map((x) => x.id);
    await o.moveOutfit(me, "live", c, -1);
    expect((await list()).outfits.map((x) => x.id)).toEqual([a, c, b]);
    expect(await shown()).toEqual(["曲0:1", "曲1:1", "コマなし:?", "曲2:3", "曲3:2"]);
    expect((await f.db.liveFrame.findMany({ where: { liveId: "live" }, orderBy: { atMs: "asc" } })).map((x) => x.outfit)).toEqual([1, 1, 3, 2]);

    await f.db.liveOutfit.update({ where: { id: b }, data: { sketchKey: "live/live/sketch/b.png", sketchCandidates: ["live/live/sketch/b.png"], name: "青" } });
    await frames.mergeOutfit(me, "live", 3); // b を c に寄せる
    expect((await list()).outfits.map((x) => [x.id, x.name, x.sketchKey])).toEqual([[a, "", null], [c, "青", "live/live/sketch/b.png"]]);
    expect(await shown()).toEqual(["曲0:1", "曲1:1", "コマなし:?", "曲2:2", "曲3:2"]);

    await save(a);
    await frames.splitOutfit(me, "live", "live-1"); // 曲1 から別の衣装
    const after = (await list()).outfits;
    expect([after.length, after[0].id, after[0].songsChecked, after[2].id]).toEqual([3, a, false, c]);
    expect(await shown()).toEqual(["曲0:1", "曲1:2", "コマなし:?", "曲2:3", "曲3:3"]);
  });

  it("あとから CLI で足したコマは、並べ替えても同じ番号の衣装に付く", async () => {
    await o.startOutfits(me, "live");
    const [a, b] = (await list()).outfits.map((x) => x.id);
    await f.db.liveFrame.create({ data: { id: "live-add", liveId: "live", date: D, atMs: 9000, song: "曲2", outfit: 2, sortOrder: 9, rect: { x: 0, y: 0, w: 1, h: 1 }, cropKey: "live-frames/live/9-crop.webp", fullKey: "live-frames/live/9-full.webp" } });
    await o.moveOutfit(me, "live", b, -1);
    expect(await f.db.liveFrame.findUnique({ where: { id: "live-add" }, select: { outfitId: true, outfit: true } })).toEqual({ outfitId: b, outfit: 1 });
    expect(await o.startOutfits(me, "live")).toEqual({ created: 0, songs: 0 });
    expect((await list()).outfits.map((x) => x.id).slice(0, 2)).toEqual([b, a]);
  });

  it("作っている間に消された衣装は、できたことにしない", async () => {
    await o.startOutfits(me, "live");
    const id = (await list()).outfits[0].id;
    await frames.setFrameRefs(me, "live", ["live-0"], id);
    onGenerate.run = async () => void (await f.db.liveOutfit.delete({ where: { id } }));
    await expect(o.generateOutfitSketch(me, await live(), id, { assetIds: [], frameIds: ["live-0"] })).rejects.toThrow("候補に入っていません");
    onGenerate.run = null;
  });

  it("本文が増えなくても、衣装を確かめたら記事に足せる", async () => {
    const { previewArticle, saveArticle } = await import("./article-generate");
    const { getLive } = await import("./lives");
    const target = async () => ({ kind: "live", live: await getLive(OWNER as never, "live") }) as never;
    await o.startOutfits(me, "live");
    expect(await saveArticle(OWNER as never, await target(), undefined)).toMatchObject({ ok: true, mode: "create" });
    expect((await previewArticle(OWNER as never, await target())).empty).toBe(true);
    const id = (await list()).outfits[0].id;
    await f.db.liveOutfit.update({ where: { id }, data: { sketchKey: "live/live/sketch/a.png" } });
    await save(id);
    const p = await previewArticle(OWNER as never, await target());
    expect([p.empty, p.addedLines]).toEqual([false, []]);
    expect(await saveArticle(OWNER as never, await target(), p.digest)).toMatchObject({ ok: true, mode: "append", added: 0 });
    const article = await f.db.article.findFirstOrThrow();
    expect(article.frontmatterExtra).toMatchObject({ live: { outfits: [{ id, order: 1 }] } });
    expect((await previewArticle(OWNER as never, await target())).empty).toBe(true);

    // 絵を出さない衣装。決めた絵と「確かめた」は残り、記事には印と見出しだけが渡る
    await o.updateOutfit(me, "live", id, { hidePicture: true, scene: " アンコール " });
    expect((await list()).outfits[0]).toMatchObject({ hidePicture: true, scene: "アンコール", sketchKey: "live/live/sketch/a.png", songsChecked: true });
    const q = await previewArticle(OWNER as never, await target());
    expect(q.empty).toBe(false);
    await saveArticle(OWNER as never, await target(), q.digest);
    const { live } = (await f.db.article.findFirstOrThrow()).frontmatterExtra as { live: { outfits: Record<string, unknown>[] } };
    expect(live.outfits[0]).toMatchObject({ id, picture: false, scene: "アンコール" });
    expect(live.outfits[0]).not.toHaveProperty("image");
  });

  it("セトリの保存し直しと、曲マスタの統合で切れない", async () => {
    await o.startOutfits(me, "live");
    const before = await shown();
    await f.db.liveSetlistItem.deleteMany({ where: { liveId: "live" } });
    await f.db.livePerformance.deleteMany({ where: { liveId: "live" } });
    expect(await shown()).toEqual(before);
    const { mergeSongs } = await import("./songs");
    await f.db.song.create({ data: { id: "s-new", title: "曲2 (正しい表記)", normalizedTitle: "曲2正しい表記" } });
    await (mergeSongs as (...a: unknown[]) => Promise<unknown>)(OWNER, "s-曲2", "s-new");
    expect((await shown())[3]).toBe("曲2 (正しい表記):2");
  });

  it("曲を直して保存できる。ほかの画面で変わっていたら書かず、ほかのライブの衣装は断る", async () => {
    await o.startOutfits(me, "live");
    const { outfits, songs } = await list();
    const seen = songsVersion(songs);
    const next = plain(songs).map((s) => (s.title === "コマなし" ? { ...s, outfitId: outfits[1].id, unsure: true } : s));
    await o.saveOutfitSongs(me, "live", { songs: next, seen, check: outfits[1].id });
    expect((await shown())[2]).toBe("コマなし:2");
    expect((await list()).outfits.map((x) => x.songsChecked)).toEqual([false, true, false]);
    // 確かめた衣装の曲を移すと、印が外れる
    const moved = (await list()).songs;
    await o.saveOutfitSongs(me, "live", { songs: plain(moved).map((s) => (s.outfitId === outfits[1].id ? { ...s, outfitId: outfits[0].id } : s)), seen: songsVersion(moved) });
    expect((await list()).outfits.map((x) => x.songsChecked)).toEqual([false, false, false]);
    await expect(o.saveOutfitSongs(me, "live", { songs: next, seen })).rejects.toThrow("ほかの画面");

    await o.startOutfits(OWNER as never, "himitsu");
    const other = (await o.listOutfits(OWNER as never, "himitsu")).outfits[0].id;
    const now = (await list()).songs;
    await expect(o.saveOutfitSongs(OWNER as never, "live", { songs: [{ ...plain(now)[0], outfitId: other }], seen: songsVersion(now) })).rejects.toThrow("衣装が見つかりません");
    await expect(o.updateOutfit(OWNER as never, "live", other, { name: "x" })).rejects.toThrow("衣装が見つかりません");
    expect((await list()).songs).toHaveLength(5);
  });

  it("コマのある衣装は消せず、無い衣装は消せる。曲は「分からない曲」に戻る", async () => {
    await o.startOutfits(me, "live");
    await expect(o.deleteOutfit(me, "live", (await list()).outfits[0].id)).rejects.toThrow("コマがある衣装は消せません");
    const id = await o.addOutfit(me, "live");
    const { songs } = await list();
    await o.saveOutfitSongs(me, "live", { songs: [...plain(songs), { outfitId: id, date: D, label: "", title: "曲マスタに無い曲", unsure: false }], seen: songsVersion(songs), check: id });
    expect((await shown()).at(-1)).toBe("曲マスタに無い曲:4");
    await o.deleteOutfit(me, "live", id);
    expect((await shown()).at(-1)).toBe("曲マスタに無い曲:?");
  });

  it("その衣装のコマだけで、縦長に描く。記事の先頭の画像は変わらない", async () => {
    await o.startOutfits(me, "live");
    const [a, b] = (await list()).outfits.map((x) => x.id);
    await frames.setFrameRefs(me, "live", ["live-0"], a);
    await frames.setFrameRefs(me, "live", ["live-2"], b);
    const refs = await frames.listFrameRefs(me, "live");
    expect([refs.byOutfit[a].refs.map((r) => r.id), refs.byOutfit[b].refs.map((r) => r.id)]).toEqual([["live-0"], ["live-2"]]);
    await expect(frames.setFrameRefs(me, "live", ["live-2"], a)).rejects.toThrow("見つかりません");
    await expect(o.generateOutfitSketch(me, await live(), a, { assetIds: [], frameIds: ["live-2"] })).rejects.toThrow("コマが見つかりません");
    expect(sent).toEqual([]);

    await o.generateOutfitSketch(me, await live(), a, { assetIds: [], frameIds: ["live-0"] });
    expect(sent[0]).toMatchObject({ layout: "portrait", photos: [{ filename: "live-0.webp" }] });
    const [first] = (await list()).outfits;
    expect([first.candidates.length, first.sketchKey]).toEqual([1, null]);
    await expect(o.selectOutfitSketch(me, await live(), b, first.candidates[0].key)).rejects.toThrow();
    await o.selectOutfitSketch(me, await live(), a, first.candidates[0].key);
    expect(await live()).toMatchObject({ sketchKey: null, sketchCandidates: [] });

    const shows = [{ date: (await list()).songs[0].date, label: "", setlist: [{ title: "曲1", section: "", participated: true, center: true }] }];
    expect(await o.loadOutfitsForArticle(me, "live", shows)).toEqual({ outfits: {}, setlists: [[{ title: "曲1", participated: true, center: true }]] });
    await save(a);
    const { outfits: out, setlists } = await o.loadOutfitsForArticle(me, "live", shows);
    expect(setlists[0][0].outfit).toBe(out.outfits?.[0].id);
    expect(out.outfits?.map((x) => [x.order, x.songs.map((s) => s.title)])).toEqual([[1, ["曲0", "曲1"]]]);
    expect(out.outfit_unknown_songs?.map((s) => s.title)).toEqual(["コマなし"]);
    expect(JSON.stringify(out)).not.toMatch(/live-frames|signed\.example/);
  });

  it("曲や衣装を直すと、記事に入れ直すまで「まだ入れていない」になる", async () => {
    const [{ buildLiveArticle, isArticleLiveStale }, { getLive }] = await Promise.all([import("./live-article"), import("./lives")]);
    await o.startOutfits(me, "live");
    const now = async () => (await getLive(me, "live"))!;
    const build = async () => JSON.parse(JSON.stringify((await buildLiveArticle(me, await now())).frontmatterExtra));
    const saved = await build();
    expect(await isArticleLiveStale(me, await now(), saved)).toBe(false);
    // 先頭の画像だけの違いと、設定欄の無い記事では出さない
    expect(await isArticleLiveStale(me, await now(), { ...saved, live: { ...saved.live, outfit_image: "https://example.com/x.png" } })).toBe(false);
    expect(await isArticleLiveStale(me, await now(), {})).toBe(false);

    await f.db.liveSetlistItem.updateMany({ where: { liveId: "live", songId: "s-曲2" }, data: { center: true } });
    expect(await isArticleLiveStale(me, await now(), saved)).toBe(true);
    expect(await isArticleLiveStale(me, await now(), await build())).toBe(false);
  });
});
