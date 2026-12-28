import { describe, expect, it, vi } from "vitest";
import { emptySeen } from "@/lib/ops/define";
import { intentsOf } from "./intents";
import { buildCard, isDeclined, isPlain, isBarePut, linkedTargets, numbersIn, mayPropose, relayRunId, saysWords, wantsDraft, wantsPhotos, type RelayOp } from "./relay-rules";
import { guideFor, HELD, wording } from "./relay-ops";

vi.mock("@/lib/db", () => ({}));
const { hideTalk } = await import("./relay");

const { OPS } = await import("@/lib/ops");
const OP = Object.fromEntries(OPS.flatMap((o) => (o.risk === "undoable" && o.name.startsWith("dossier.") ? [o] : [])).map((o) => [o.name.slice(8), o]));
const BASE = "https://akashic.example.com";
const op = (o: Partial<RelayOp> = {}): RelayOp => ({ op: "dossier.create", status: "done", undoable: true, label: "", path: "/studio/d1", names: [], count: 0, twin: false, exposes: false, decide: null, doneTitle: "", hides: false, dossierId: "d1", dossierTitle: "冬の散歩", assets: 0, changed: { title: false, memo: false }, button: "", ...o });
const card = (o: Partial<Parameters<typeof buildCard>[0]>) => buildCard({ status: "done", error: null, ops: [], found: 0, choices: 0, openText: null, visible: "", baseUrl: BASE, ...o });

describe("Discord からの頼みの決まり", () => {
  it("すぐ動かすのは、題・メモ・相手の企画が、頼んだ人の文から分かるときだけ", () => {
    const seen = emptySeen();
    seen.dossiers.set("d1", { title: "冬の散歩" });
    expect(isPlain(OP.create, { title: "冬の散歩" }, "「冬の 散歩」の企画を作って", seen, null)).toBe(true);
    expect(isPlain(OP.create, { title: "夏の海" }, "「冬の散歩」の企画を作って", seen, null)).toBe(false);
    expect(isPlain(OP.create, { title: "冬" }, "冬の企画を作って", seen, null)).toBe(false);
    expect(isPlain(OP.addAssets, { dossierId: "d1" }, "これ入れて", seen, null)).toBe(false);
    expect(isPlain(OP.addAssets, { dossierId: "d1" }, "これ入れて", seen, "d1")).toBe(true);
    expect(isPlain(OP.addAssets, { dossierId: "d1" }, "冬の散歩に入れて", seen, null)).toBe(true);
    expect(isPlain(OP.edit, { dossierId: "d1", memo: "AI が考えたメモ" }, "メモに何か書いて", seen, "d1")).toBe(false);
  });

  it("AI が選び間違えても、頼んでいない素材・企画・消し方は、すぐには動かさない", () => {
    const seen = emptySeen();
    seen.dossiers.set("d1", { title: "冬の散歩" });
    seen.dossiers.set("d2", { title: "話したいことから始める" });
    expect(isPlain(OP.create, { title: "冬の散歩", assetIds: ["a"] }, "「冬の散歩」って企画作って", seen, null)).toBe(false);
    expect(isPlain(OP.create, { title: "冬の散歩", assetIds: ["a"] }, "「冬の散歩」って企画作って写真も入れて", seen, null)).toBe(true);
    expect(isPlain(OP.addAssets, { dossierId: "d1" }, "この企画に散歩のブログを入れて", seen, "A")).toBe(false);
    expect(isPlain(OP.addAssets, { dossierId: "d2" }, "先週のブログから写真を企画に入れて", seen, "A")).toBe(false);
    expect(isPlain(OP.addAssets, { dossierId: "d1" }, "その中で一番古いのはどれ？", seen, "d1")).toBe(false);
    const memo = "この企画のメモに「写真を足す」って足して";
    expect(isPlain(OP.edit, { dossierId: "d1", memo: "写真を足す", memoMode: "append" }, memo, seen, "d1")).toBe(true);
    expect(isPlain(OP.edit, { dossierId: "d1", memo: "写真を足す", memoMode: "replace" }, memo, seen, "d1")).toBe(false);
    expect(isPlain(OP.edit, { dossierId: "d1", memo: "", memoMode: "replace" }, "この企画のメモを直して", seen, "d1")).toBe(false);
    for (const no of ["「冬の散歩」の企画を作るのはやめて", "「冬の散歩」の企画は作るな", "「冬の散歩」の企画、作っちゃだめ"]) expect(isPlain(OP.create, { title: "冬の散歩" }, no, seen, null), no).toBe(false);
  });

  it("「企画にできる？」は作る頼み。昔の話や、企画でできることの質問は違う", () => {
    for (const t of ["これ企画にできる？", "これ企画にして", "企画にできますか"]) expect(intentsOf(t).has("create"), t).toBe(true);
    for (const t of ["この企画にできることを教えて", "前に企画にしてたブログを探して", "企画にしてもらった写真どれ", "企画にしてないブログを探して", "この企画にできるだけ多く写真を入れて", "企画にできるブログある？", "この写真、いつくれたやつ？"]) expect(intentsOf(t).has("create"), t).toBe(false);
  });

  it("確認カードを出してよいのは、企画の話のとき。「しないで」は動かさない", () => {
    expect(mayPropose("これ企画にできる？", false)).toBe(true);
    expect(mayPropose("これいいね", false)).toBe(false);
    expect(mayPropose("これも", true)).toBe(true);
    expect(mayPropose("企画は作らないで", true)).toBe(false);
    for (const t of ["企画にしないで", "企画にしなくていい"]) expect([mayPropose(t, true), isDeclined(t)], t).toEqual([false, true]);
    expect([isDeclined("その企画は作らないで"), isDeclined("写真は入れないで、企画だけ作って"), isDeclined("作って")]).toEqual([true, false, false]);
  });

  it("リンクは Akashic の 1 件のページだけ", () => {
    expect(linkedTargets(`${BASE}/studio/abcdefgh1/materials に入れて`, BASE)).toEqual([{ kind: "dossier", id: "abcdefgh1" }]);
    expect(linkedTargets(`${BASE}/places/p1?x=1 の名前を直して`, BASE)).toEqual([{ kind: "place", id: "p1" }]);
    expect(linkedTargets(`https://evil.example.com/studio/abcdefgh1 ${BASE}/articles/push`, BASE)).toEqual([]);
    expect(linkedTargets(`${BASE}/studio/abcdefgh1 ${BASE}/studio/abcdefgh2`, BASE)).toHaveLength(2);
  });

  it("企画のほかの操作も、書く言葉と相手が今の文から分かるときだけ、すぐ動かす", () => {
    const seen = emptySeen();
    seen.words.set("w1", { title: "ぽかぽか" });
    seen.places.set("p1", { title: "みなと公園", meta: "" });
    seen.assets.set("a1", { title: "散歩のブログ", meta: "" });
    const by = (name: string) => OPS.find((o) => o.name === name) as (typeof OP)[string];
    const word = by("dictionary.edit");
    expect(isPlain(word, { id: "w1", meaning: "あたたかい" }, "辞典の「ぽかぽか」の意味を「あたたかい」に変えて", seen, null)).toBe(true);
    expect(isPlain(word, { id: "w1", meaning: "AI の考えた意味" }, "辞典の「ぽかぽか」の意味を直して", seen, null)).toBe(false);
    expect(isPlain(word, { id: "w1", meaning: "あたたかい" }, "辞典の意味を「あたたかい」に変えて", seen, null)).toBe(false);
    expect(isPlain(word, { id: "w1", meaning: "あたたかい" }, "意味を「あたたかい」に変えて", seen, "w1")).toBe(true);
    expect(isPlain(word, { id: "w1", meaning: "" }, "辞典の「ぽかぽか」の意味を変えて", seen, null)).toBe(false);
    expect(isPlain(word, { id: "unknown", meaning: "あたたかい" }, "辞典の意味を「あたたかい」に変えて", seen, "w1")).toBe(false);
    // 素材は、題を言っているか、この発言に付いた写真のときだけ
    seen.dossiers.set("d1", { title: "冬の散歩" });
    const remove = by("dossier.removeAssets");
    expect(isPlain(remove, { dossierId: "d1", assetIds: ["a1"] }, "一番上のを外して", seen, "d1")).toBe(false);
    expect(isPlain(remove, { dossierId: "d1", assetIds: ["a1"] }, "散歩のブログを外して", seen, "d1")).toBe(true);
    expect(isPlain(OP.create, { title: "冬の散歩", assetIds: ["a1"] }, "この写真で「冬の散歩」の企画を作って", seen, null, new Set(["a1"]))).toBe(true);
    // AI が書いた入力で見る。サーバーが足した値 (場所の住所など) は、頼みの文に無くてよい
    expect(isPlain(by("place.edit"), { placeId: "p1", name: "港の公園", spot: { address: "どこか" } }, "聖地「みなと公園」の名前を「港の公園」に変えて", seen, null, new Set(), { placeId: "p1", name: "港の公園" })).toBe(true);
  });

  it("ほかの欄に紛れた相手・文・消す頼みも見逃さない。決まった値と日付だけは見ない", () => {
    const seen = emptySeen();
    seen.lives.set("live0001", { title: "夏ツアー" } as never);
    const live = OPS.find((o) => o.name === "live.save")! as unknown as (typeof OP)[string];
    const said = "ライブ「夏ツアー」に 12/30 の公演を足して";
    const add = { id: "live0001", performances: [{ date: "2026-12-30" }] };
    expect(isPlain(live, add, said, seen, null)).toBe(true);
    expect(isPlain(live, { ...add, removePerformances: ["perf0001"] }, said, seen, null)).toBe(false);
    expect(isPlain(live, { ...add, removePerformances: ["perf0001"] }, "ライブ「夏ツアー」の 8/1 の公演を消して", seen, null)).toBe(false);
    expect(isPlain(live, { ...add, hashtags: ["#evil"] }, said, seen, null)).toBe(false);
  });

  it("番号で指したものと、写真だけの短い頼みを読む", () => {
    expect([...numbersIn("2 と 3 を外して")]).toEqual([2, 3]);
    expect([...numbersIn("４は外して")]).toEqual([4]);
    expect([...numbersIn("12/21 の写真 3 枚と 10 件を 2 つの企画に、9 月分")]).toEqual([]);
    expect(["この写真も入れて", "これも入れて！", "写真 3枚、足して"].map(isBarePut)).toEqual([true, true, true]);
    expect(["この写真、買い物リストに入れて", "これかわいい"].map(isBarePut)).toEqual([false, false]);
  });

  it("案は、ほかの操作と一緒でも隠さない。サイトに出ているものを変えるカードには、実行のボタンを出さない", () => {
    const proposals = { count: 2, dossierId: "d1", threadId: "t1" };
    const both = card({ ops: [op({ op: "dossier.addAssets", assets: 1 })], proposals });
    expect(both.title).toBe("✓ 企画に 1 件入れました");
    expect(both.lines.join()).toContain("本文の案を 2 つ用意しました");
    expect(both.buttons[0]).toMatchObject({ url: `${BASE}/studio/d1?fitan=t1` });
    expect(card({ ops: [op({ status: "confirm", button: "作る" })], proposals }).buttons.at(-1)).toMatchObject({ url: `${BASE}/studio/d1?fitan=t1` });
    const site = card({ ops: [op({ op: "asset.edit", path: "/assets/a1", dossierId: null, status: "confirm", exposes: true, button: "直す" })] });
    expect(JSON.stringify(site.buttons)).not.toContain('"run"');
    expect(site.buttons[0]).toMatchObject({ url: `${BASE}/assets/a1` });
  });

  it("下書きの頼み。お知らせの下書き・見るだけ・打ち消しは違う", () => {
    for (const t of ["下書きの案も作っといて", "この企画の下書きを書いて", "「冬の散歩」の本文の案を出して", "下書きお願い"]) expect(wantsDraft(t), t).toBe(true);
    for (const t of ["お知らせの下書きを作って", "下書きを見せて", "下書きは作らないで", "下書きの記事を公開して", "「下書き」って企画作って", "本文を読んで", "本文に書いてあることを教えて", "下書きの書き方を教えて"]) expect(wantsDraft(t), t).toBe(false);
  });

  it("写真は、企画などに入れる頼みのときだけ取り込む", () => {
    expect([wantsPhotos("この写真、企画に入れて", false), wantsPhotos("これも入れて", true), wantsPhotos("この写真で企画作って", false)]).toEqual([true, true, true]);
    expect([wantsPhotos("この写真かわいい", true), wantsPhotos("これ入れて", false), wantsPhotos("この写真は企画に入れないで", true)]).toEqual([false, false, false]);
  });

  it("操作の名前から「〜しました」「〜しますか？」を作る。どの操作でも、おかしな形にならない", () => {
    expect([wording("辞典に言葉を足す", "done"), wording("聖地に登録する", "ask"), wording("言葉記事の企画を作る", "done")]).toEqual(["辞典に言葉を足しました", "聖地に登録しますか？", "言葉記事の企画を作りました"]);
    expect([wording("お知らせの下書きを作る・直す", "done"), wording("聖地の別名を足す・外す", "ask")]).toEqual(["お知らせの下書きを変更しました", "聖地の別名を変更しますか？"]);
    expect(wording("聖地を素材・記事・企画から外す", "done")).toBe("聖地を素材・記事・企画から外しました");
    const odd = OPS.filter((o) => o.risk === "undoable" && !(o.name in HELD)).map((o) => wording(o.label, "done")).filter((w) => !/(?:し|り|け|え|れ|ぎ|べ|き)ました$/.test(w));
    expect(odd).toEqual([]);
  });

  it("頼みの番号は、人と発言で決まる", () => {
    expect(relayRunId("u", "1")).toBe(relayRunId("u", "1"));
    expect(new Set([relayRunId("u", "1"), relayRunId("u", "2"), relayRunId("v", "1")]).size).toBe(3);
  });

  it("題は、もう見えている言葉のときだけ出す", () => {
    expect(card({ ops: [op()], visible: "「冬の散歩」って企画作って" }).lines).toEqual(["企画: 冬の散歩"]);
    expect(JSON.stringify(card({ ops: [op()], visible: "企画作って" }))).not.toContain("冬の散歩");
    const waiting = card({ ops: [op({ status: "confirm", dossierId: null, button: "作る" })] });
    expect(waiting.lines.join()).toContain("中身を見る");
    expect(saysWords("a", "a")).toBe(false);
  });

  it("済んだものと待っているものが混ざっても、済んだものを隠さない", () => {
    const c = card({ ops: [op(), op({ op: "dossier.addAssets", status: "confirm", assets: 25, button: "25 件入れる" })] });
    expect(c.title).toBe("企画に 25 件入れますか？");
    expect(c.lines).toContain("✓ 企画を作りました");
    expect(c.buttons.map((b) => b.label)).toEqual(["25 件入れる", "やめる", "中身を見る", "元に戻す"]);
  });

  it("企画のほかの操作も、名前は見えているときだけ出し、画面の URL から検索の言葉を落とす", () => {
    const word = op({ op: "dictionary.edit", label: "辞典の項目を直す", path: "/dictionary/w1", dossierId: null, dossierTitle: "", names: ["ぽかぽか"], count: 1 });
    expect(card({ ops: [word], visible: "辞典の「ぽかぽか」を直して" })).toMatchObject({ title: "✓ 辞典の項目を直しました", lines: ["名前: ぽかぽか"], buttons: [{ label: "画面で開く", url: `${BASE}/dictionary/w1` }, {}, {}] });
    expect(JSON.stringify(card({ ops: [word], visible: "さっきのを直して" }))).not.toContain("ぽかぽか");
  });

  it("企画が 2 つなら、ボタンで見分けられる", () => {
    const two = [op(), op({ path: "/studio/d2", dossierId: "d2", dossierTitle: "好きなパンの話" })];
    expect(card({ ops: two, visible: "冬の散歩と、好きなパンの話" }).buttons.slice(0, 2).map((b) => b.label)).toEqual(["「冬の散歩」を開く", "「好きなパンの話」を開く"]);
    expect(card({ ops: two, visible: "冬の散歩" }).buttons.slice(0, 2).map((b) => b.label)).toEqual(["「冬の散歩」を開く", "作業台で開く 2"]);
  });

  it("できない操作は画面へ案内し、用意した案・残る写真のことを書く", () => {
    const guides = [guideFor("article.push")!];
    expect(card({ guides })).toMatchObject({ title: "Akashic の画面でできます", buttons: [{ label: "送信待ちの記事を開く", url: `${BASE}/articles/push` }, {}] });
    expect(card({ ops: [op()], guides }).lines.join()).toContain("Discord ではできません");
    expect(card({ proposals: { count: 3, dossierId: "d1", threadId: "t1" } })).toMatchObject({ title: "✓ 本文の案を 3 つ用意しました", buttons: [{ url: `${BASE}/studio/d1?fitan=t1` }, {}] });
    expect(card({ ops: [op()], photos: { saved: 2, failed: 1 } }).lines.join()).toMatch(/1 枚は取り込めません.*素材には残ります/);
    expect(guideFor("asset.edit", "/assets/a1?x=1")?.path).toBe("/assets/a1");
    expect(guideFor("asset.edit", "/testimonials?status=approved")?.path).toBe("/assets");
  });

  it("途中で止まった・失敗した回も、うまくいったように書かない", () => {
    expect(card({ status: "failed", error: "止まりました" })).toMatchObject({ tone: "error", lines: ["止まりました"] });
    expect(card({ status: "failed", error: "止まりました", ops: [op()] }).lines).toContain("止まりました");
  });
});

describe("中身からトークの文を落とす", () => {
  const user = { id: "u", role: "admin", clearance: "restricted" };
  const talk = "きょうは雨だったので家にいました";
  const d = { lines: [{ text: "見つかりました" }, { text: `1. ${talk}`, url: `${BASE}/assets/a` }], choices: [{ index: 0, label: talk }, { index: 1, label: "入れて" }] };
  const finder = async (_: unknown, text: string) => (text.includes(talk) ? [{ text: talk, label: "t" }] : []);

  it("その行だけを落とし、リンクと、選択肢の番号は残す", async () => {
    const r = await hideTalk(user, d, async () => ({ assetIds: ["a"] }), finder);
    expect(JSON.stringify(r)).not.toContain(talk);
    expect(r.lines[0].text).toBe("見つかりました");
    expect(r.lines[1].url).toBe(`${BASE}/assets/a`);
    expect(r.choices).toEqual([{ index: 1, label: "入れて" }]);
  });

  it("確かめられない・落としきれないときは、文を 1 つも出さない", async () => {
    for (const find of [async () => Promise.reject(new Error("x")), async () => [{ text: "どこにも無い", label: "t" }]]) {
      const r = await hideTalk(user, d, async () => ({ assetIds: ["a"] }), find);
      expect(JSON.stringify(r)).not.toMatch(/見つかりました|雨だった/);
      expect(r.lines.some((l) => l.url)).toBe(true);
    }
  });
});
