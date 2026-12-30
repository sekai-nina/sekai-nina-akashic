import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ withSession: vi.fn() }));
vi.mock("./dossiers", () => ({ NOT_CLIP_POOL: {} }));
vi.mock("./dossier-materials", () => ({ PUBLISHABLE: new Set(["public", "internal"]) }));
import { computePending, computeSkipped, leftoverMarks, nextMarks, type ArticleState, type DossierRow, type ItemRow } from "./dossier-sync-queue";
import { exclusionKey } from "@/lib/meetgreet/append";
import { againKey, skippedKey, storedExclusions, withoutSkippedItems } from "./material-skip";

const at = (day: number) => new Date(`2026-10-${String(day).padStart(2, "0")}T00:00:00Z`);
const BLOG = "https://www.hinatazaka46.com/s/official/diary/detail/1";
let seq = 0;

interface ItemPatch {
  excerpt?: string;
  note?: string;
  createdAt?: Date;
  kind?: string;
  title?: string;
  url?: string | null;
  sourceKind?: string;
  classification?: string;
}
const item = (assetId: string, p: ItemPatch = {}): ItemRow => ({
  id: `item${++seq}`,
  assetId,
  excerpt: p.excerpt ?? "",
  note: p.note ?? "",
  createdAt: p.createdAt ?? at(24),
  asset: {
    kind: p.kind ?? "text",
    title: p.title ?? "坂井新奈ブログ「風の向くまま」",
    canonicalDate: null,
    classification: p.classification ?? "internal",
    sourceRecords: [{ sourceKind: p.sourceKind ?? "blog", title: "風の向くまま", url: p.url === undefined ? BLOG : p.url }],
  },
});
const row = (items: ItemRow[], patch: Partial<DossierRow> = {}): DossierRow => ({
  id: "d1",
  title: "企画",
  articleTemplate: null,
  articleExclusions: [],
  meetGreet: null,
  live: null,
  articles: [{ id: "a1" }],
  items,
  ...patch,
});
const state = (patch: Partial<ArticleState> = {}): ArticleState => ({
  citedAssets: new Set(),
  citedUrls: new Set(),
  bodies: [""],
  ...patch,
});
const pendingIds = (r: DossierRow, s: ArticleState) => computePending(r, s)?.clips.map((c) => c.assetId) ?? [];
const talk = (assetId: string) => item(assetId, { title: "Talk 2026.10.1 12:00", sourceKind: "other", url: null });

describe("computePending (スナップなど本文を AI / 人が書くテンプレート・未設定)", () => {
  it("出典になっていないアセットだけ、新しく入れた順に返す", () => {
    const items = [
      item("x", { createdAt: at(1) }),
      item("y", { createdAt: at(24), url: null }),
      item("z", { createdAt: at(10), url: null }),
    ];
    const p = computePending(row(items, { articleTemplate: "attribute" }), state({ citedAssets: new Set(["x"]) }));
    expect(p?.clips.map((c) => c.assetId)).toEqual(["y", "z"]);
    expect(p?.latestAt).toEqual(at(24));
  });

  it("記事の無い企画は反映待ちにしない (未記事化の側に出る)", () => {
    expect(computePending(row([item("x")], { articles: [] }), state())).toBeNull();
  });

  it("出典は URL でも突き合わせる (URL だけの出典・先頭画像が出典のブログ)", () => {
    expect(pendingIds(row([item("x")]), state({ citedUrls: new Set([BLOG]) }))).toEqual([]);
  });

  it("「今後足さない」のアセットは数えない", () => {
    expect(pendingIds(row([item("x")], { articleExclusions: [exclusionKey("source", "x")] }), state())).toEqual([]);
  });

  it("器のある企画は器の除外を見る", () => {
    const meetgreet = row([talk("t")], { articleTemplate: "meetgreet", meetGreet: { articleExclusions: ["asset:t"] } });
    expect(pendingIds(meetgreet, state())).toEqual([]);
    const live = row([talk("t")], { articleTemplate: "live", articleExclusions: ["asset:t"], live: { articleExclusions: [] } });
    expect(pendingIds(live, state())).toEqual(["t"]);
  });

  it("トークは ID で出典になっていれば反映済み", () => {
    expect(pendingIds(row([talk("t")], { articleTemplate: "meetgreet" }), state({ citedAssets: new Set(["t"]) }))).toEqual([]);
  });

  it("公開リポジトリに載せられない機密・見えないアセットは数えない", () => {
    const hidden: ItemRow = { ...item("h"), asset: null };
    expect(pendingIds(row([item("c", { classification: "confidential" }), hidden]), state())).toEqual([]);
  });

  it("同じアセットを抜粋ごとに入れたものは別々に数える (一覧と記事画面の件数が揃う)", () => {
    const items = [item("y", { excerpt: "一つ目", url: null }), item("y", { excerpt: "二つ目", url: null })];
    expect(pendingIds(row(items), state())).toEqual(["y", "y"]);
  });
});

describe("computePending の抜粋 (引用を本文に足すテンプレート)", () => {
  const excerpt = "今日はレッスンでした\n次の行";

  it("ブログが出典済みでも、先頭行が本文に無い抜粋は未反映", () => {
    const r = row([item("x", { excerpt })], { articleTemplate: "quote_blog" });
    expect(pendingIds(r, state({ citedAssets: new Set(["x"]), bodies: ["> 別の抜粋"] }))).toEqual(["x"]);
    expect(pendingIds(r, state({ bodies: ["> 今日はレッスンでした"] }))).toEqual([]);
  });

  it("差分で外した抜粋 (quote: キー) は数えない", () => {
    const r = row([item("x", { excerpt })], {
      articleTemplate: "meetgreet",
      meetGreet: { articleExclusions: [exclusionKey("quote", excerpt)] },
    });
    expect(pendingIds(r, state())).toEqual([]);
  });

  it("運営ブログの抜粋・抜粋の無い本文は引用にならないので数えない", () => {
    const staff = item("s", { excerpt, url: "https://www.hinatazaka46.com/s/official/diary/manager/1" });
    expect(pendingIds(row([staff, item("x")], { articleTemplate: "meetgreet" }), state())).toEqual([]);
  });

  it("言葉 (ブログ) は抜粋以外 (画像・トーク) を数えない", () => {
    const image = item("i", { kind: "image", title: "坂井新奈ブログ「風の向くまま」 (1/4)" });
    expect(pendingIds(row([image, talk("t")], { articleTemplate: "quote_blog" }), state())).toEqual([]);
  });
});

describe("computePending のブログ画像", () => {
  const img1 = item("i1", { kind: "image", title: "坂井新奈ブログ「風の向くまま」 (1/4)" });
  const img2 = item("i2", { kind: "image", title: "坂井新奈ブログ「風の向くまま」 (2/4)" });
  const line = "- 【ブログ・画像】坂井新奈ブログ「風の向くまま」 (1/4)^[3]";

  it("関連メディアの行に載っている画像は反映済み (画像は出典にならず、ブログ本文が出典)", () => {
    const body = `## 関連メディア\n\n${line}\n`;
    expect(pendingIds(row([img1, img2], { articleTemplate: "meetgreet" }), state({ bodies: [body] }))).toEqual(["i2"]);
  });

  it.each(["outing", "item"])("行で足すテンプレート (%s) では、ブログの出典が URL で当たっても行が無ければ未反映", (articleTemplate) => {
    expect(pendingIds(row([img1], { articleTemplate }), state({ citedUrls: new Set([BLOG]) }))).toEqual(["i1"]);
  });

  it.each(["outing", "item"])("行で足すテンプレート (%s) で画像を全部外したブログは、本文も反映待ちに残さない", (articleTemplate) => {
    const blog = item("b");
    const r = (articleExclusions: string[]) => row([blog, img1, img2], { articleTemplate, articleExclusions });
    expect(pendingIds(r([exclusionKey("source", "i1"), exclusionKey("source", "i2")]), state())).toEqual([]);
    // 1 枚でも残っていれば、その行の宛先として本文の出典も差分に出る
    expect(pendingIds(r([exclusionKey("source", "i1")]), state()).sort()).toEqual(["b", "i2"]);
  });

  it("足す行が残っていないかは、機密の画像を数えず、本文に載っている行は足さないものとして見る", () => {
    const secret = item("s", { kind: "image", title: "機密の写真", classification: "confidential" });
    const lined = `- 【ブログ・画像】${img2.asset!.title}^[1]`;
    const r = row([item("b"), img1, img2, secret], { articleTemplate: "outing", articleExclusions: [exclusionKey("source", "i1")] });
    expect(pendingIds(r, state({ bodies: [lined] }))).toEqual([]);
  });

  it("画像を全部外しても、抜粋・メモつきの本文は黙って消さない", () => {
    const r = row([item("b", { note: "人のメモ" }), img1], { articleTemplate: "outing", articleExclusions: [exclusionKey("source", "i1")] });
    expect(pendingIds(r, state())).toEqual(["b"]);
  });

  it("スナップでは、ブログの出典が URL で当たれば画像も反映済み (差分に出ない)", () => {
    expect(pendingIds(row([img1], { articleTemplate: "attribute" }), state({ citedUrls: new Set([BLOG]) }))).toEqual([]);
  });

  it("題が本文に出てくるだけ (行の形でない) なら反映済みにしない", () => {
    const body = "坂井新奈ブログ「風の向くまま」 (1/4) について";
    expect(pendingIds(row([img1], { articleTemplate: "meetgreet" }), state({ bodies: [body] }))).toEqual(["i1"]);
  });

  it("複数記事のどれかに載っていれば反映済み", () => {
    const r = row([img1], { articleTemplate: "meetgreet", articles: [{ id: "a1" }, { id: "a2" }] });
    expect(pendingIds(r, state({ bodies: ["", line] }))).toEqual([]);
  });
});

describe("computePending (取り込んだあとに出典済みの素材へ足したメモ・抜粋)", () => {
  const synced = state({ citedAssets: new Set(["x"]), materialsSyncedAt: at(20) });

  it("おでかけでは、記事を作ったあとに入れたメモつきのクリップは出典済みでも未反映", () => {
    const items = [item("x", { createdAt: at(1) }), item("x", { createdAt: at(21), note: "バタービールを飲んだ" })];
    expect(pendingIds(row(items, { articleTemplate: "outing" }), synced)).toEqual(["x"]);
  });

  it("本文に ^[n] で足した出典の写しは、記事を作ったあとにできても反映済み", () => {
    const source = { assetId: "x", sourceNo: 8, status: "applied", note: "", excerpt: "一緒に行ったの" };
    const ids = (p: ItemPatch, s: { assetId?: string; status?: string; sourceNo?: null } = {}) =>
      pendingIds(row([item("x", { createdAt: at(21), ...p })], { articleTemplate: "outing" }), { ...synced, sources: [{ ...source, ...s }] });
    expect(ids({ excerpt: "一緒に行ったの" })).toEqual([]);
    // 別の抜粋・人が足したメモは新しい素材
    expect(ids({ excerpt: "別の所の抜粋" })).toEqual(["x"]);
    expect(ids({ excerpt: "一緒に行ったの", note: "二人の恒例" })).toEqual(["x"]);
    // まだ本文で番号を使っていない出典・別のアセットの出典は、載ったことにしない
    expect(ids({ excerpt: "一緒に行ったの" }, { status: "pending", sourceNo: null })).toEqual(["x"]);
    expect(ids({ excerpt: "一緒に行ったの" }, { assetId: "y" })).toEqual(["x"]);
  });

  it("メモも抜粋も無いクリップ・取り込む前に入れたクリップは反映済み", () => {
    const items = [item("x", { createdAt: at(21) }), item("x", { createdAt: at(19), note: "前から入っていたメモ" })];
    expect(pendingIds(row(items, { articleTemplate: "outing" }), synced)).toEqual([]);
  });

  it("本文を機械で組むテンプレート・取り込んだ時刻の無い記事は見ない", () => {
    const items = [item("x", { createdAt: at(21), note: "メモ" })];
    expect(pendingIds(row(items, { articleTemplate: "meetgreet" }), synced)).toEqual([]);
    expect(
      pendingIds(row(items, { articleTemplate: "outing" }), state({ citedAssets: new Set(["x"]) }))
    ).toEqual([]);
  });
});

describe("「入れない」にした素材", () => {
  const excerpt = "今日はレッスンでした";
  const marksOf = (r: DossierRow) => storedExclusions(r);
  const withMarks = (r: DossierRow, articleExclusions: string[]): DossierRow =>
    r.meetGreet ? { ...r, meetGreet: { articleExclusions } } : { ...r, articleExclusions };
  /** アイテムを「入れない」にする・戻す */
  function press(r: DossierRow, s: ArticleState, itemId: string, skip: boolean): DossierRow {
    const clip = (skip ? computePending(r, s)!.clips : computeSkipped(r, s)).find((c) => c.itemId === itemId)!;
    return withMarks(r, nextMarks(marksOf(r), clip, skip));
  }
  const pending = (r: DossierRow, s: ArticleState) => (computePending(r, s)?.clips ?? []).map((c) => c.itemId).sort();
  const skipped = (r: DossierRow, s: ArticleState) => computeSkipped(r, s).map((c) => c.itemId).sort();

  const mg = { articleTemplate: "meetgreet", meetGreet: { articleExclusions: [] } };
  const cases: [string, DossierRow, ArticleState][] = [
    ["スナップのブログ", row([item("x", { excerpt })], { articleTemplate: "attribute" }), state()],
    ["ミーグリの画像", row([item("i", { kind: "image", title: "見本 (1/2)" })], mg), state()],
    ["ミーグリの抜粋", row([item("x", { excerpt })], mg), state()],
    ["種類が決まっていない企画の抜粋", row([item("x", { excerpt })]), state()],
    ["記事に載っている素材のメモ", row([item("x", { note: "あとで足したメモ" })], { articleTemplate: "item" }), state({ citedAssets: new Set(["x"]), materialsSyncedAt: at(1) })],
  ];
  it.each(cases)("%s: 消えて戻せる側に出て、戻すとまた出る", (_, r, s) => {
    const [id] = pending(r, s);
    const off = press(r, s, id, true);
    expect([pending(off, s), skipped(off, s)]).toEqual([[], [id]]);
    const on = press(off, s, id, false);
    expect([pending(on, s), skipped(on, s)]).toEqual([[id], []]);
  });

  it("同じブログの抜粋は 1 つずつ外れる", () => {
    const [one, two] = [item("x", { excerpt: "一つ目" }), item("x", { excerpt: "二つ目" })];
    for (const patch of [{ articleTemplate: "attribute" }, mg]) {
      const r = press(row([one, two], patch), state(), one.id, true);
      expect([pending(r, state()), skipped(r, state())]).toEqual([[two.id], [one.id]]);
    }
  });

  it("おでかけのブログの画像を全部外しても、本文は黙って消えない", () => {
    const [text, img] = [item("b"), item("i", { kind: "image", title: "見本 (1/1)" })];
    const r = press(row([text, img], { articleTemplate: "outing" }), state(), img.id, true);
    expect([pending(r, state()), skipped(r, state())]).toEqual([[text.id], [img.id]]);
  });

  it("載っている素材のメモは、取り込んだ時刻が進んでも戻せて、戻すとまた出る", () => {
    const r = row([item("x", { note: "メモ" })], { articleTemplate: "item" });
    const id = r.items[0].id;
    const off = press(r, state({ citedAssets: new Set(["x"]), materialsSyncedAt: at(1) }), id, true);
    const later = state({ citedAssets: new Set(["x"]), materialsSyncedAt: at(30) });
    expect([pending(off, later), skipped(off, later)]).toEqual([[], [id]]);
    const on = press(off, later, id, false);
    expect([pending(on, later), skipped(on, later)]).toEqual([[id], []]);
  });

  it("外したあとで本文に入れた素材は戻せる側に出さず、新しく付けたメモには気づける", () => {
    const old = item("x");
    const memo = item("x", { note: "あとで足したメモ" });
    const r = row([old, memo], { articleTemplate: "item", articleExclusions: ["asset:x", skippedKey(old.id)] });
    const s = state({ citedAssets: new Set(["x"]), materialsSyncedAt: at(1) });
    expect([pending(r, s), skipped(r, s)]).toEqual([[memo.id], []]);
  });

  it("前の画面で外したもの (アセットの印) も戻せる", () => {
    const r = row([talk("t")], { articleTemplate: "item", articleExclusions: ["asset:t"] });
    const id = r.items[0].id;
    expect([pending(r, state()), skipped(r, state())]).toEqual([[], [id]]);
    expect(pending(press(r, state(), id, false), state())).toEqual([id]);
  });
});

describe("組み立ての前に外す (withoutSkippedItems)", () => {
  const i = (id: string, assetId: string) => ({ id, asset: { id: assetId } });
  it("印のあるアイテムだけ外し、1 件も残らないアセットを返す", () => {
    const r = withoutSkippedItems([i("1", "x"), i("2", "x"), i("3", "y")], [skippedKey("1"), skippedKey("3"), "asset:x"]);
    expect([r.items.map((k) => k.id), r.assetIds]).toEqual([["2"], ["y"]]);
  });
});

describe("組み込みで使わなかった素材", () => {
  const base = { readAt: at(28), unusedKeys: [], unusedItemIds: [], readAgain: [], restToo: true };
  it("1 件ずつ「入れない」になり、案のあとに入れたものは残る", () => {
    const [used, left, late] = [item("u", { url: null }), item("l", { url: null }), item("n", { url: null, createdAt: at(29) })];
    const r = row([used, left, late], { articleTemplate: "attribute" });
    const s = state({ citedAssets: new Set(["u"]) });
    expect(leftoverMarks(r, s, base).next).toEqual([skippedKey(left.id)]);
    // 出典を足せなかったときは、やり直せるように残す
    expect(leftoverMarks(r, s, { ...base, restToo: false }).next).toEqual([]);
  });

  it("使わなかったメモ・消した行もアイテムの印になり、企画に無いものはキーのまま。使った「戻した」印は消える", () => {
    const [memo, img] = [item("x", { note: "メモ" }), item("i", { kind: "image", title: "見本 (1/1)" })];
    const r = row([memo, img], { articleTemplate: "outing", articleExclusions: [againKey(memo.id), againKey("other")] });
    const s = state({ citedAssets: new Set(["x"]), materialsSyncedAt: at(28) });
    const { next } = leftoverMarks(r, s, { ...base, restToo: false, unusedKeys: ["asset:i", "link:1"], unusedItemIds: [memo.id], readAgain: [againKey(memo.id)] });
    expect(next).toEqual([againKey("other"), skippedKey(memo.id), skippedKey(img.id), "link:1"]);
  });

  it("戻した素材を使って保存したら、「入れない」に戻さない", () => {
    const memo = item("x", { note: "メモ" });
    const r = row([memo], { articleTemplate: "outing", articleExclusions: [againKey(memo.id)] });
    const s = state({ citedAssets: new Set(["x"]), materialsSyncedAt: at(28) });
    expect(leftoverMarks(r, s, { ...base, readAgain: [againKey(memo.id)] })).toEqual({ next: [], added: [] });
  });
});

describe("記事に入れるときに AI を呼ぶか", () => {
  const ai = (i: ItemRow, articleTemplate: string | null) => computePending(row([i], { articleTemplate }), state())?.clips[0].ai;
  const image = { kind: "image", title: "見本 (1/2)", note: "メモ" };
  it("行だけ足す素材と、機械で組む種類・種類の無い企画は呼ばない", () => {
    expect(ai(item("i", image), "outing")).toBe("no");
    expect(ai(item("i", image), "meetgreet")).toBe("no");
    expect(ai(item("i", image), null)).toBe("no");
  });
  it("文を書き足す種類は呼ぶ。動画は中身しだい", () => {
    expect(ai(item("i", image), "attribute")).toBe("yes");
    expect(ai(item("x"), "item")).toBe("yes");
    expect(ai(item("v", { kind: "video", title: "番組" }), "item")).toBe("maybe");
  });
});
