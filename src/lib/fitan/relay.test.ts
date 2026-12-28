import { describe, expect, it, vi } from "vitest";
import { emptySeen } from "@/lib/ops/define";
import { intentsOf } from "./intents";
import { buildCard, isDeclined, isPlain, linkedDossier, mayPropose, relayRunId, saysWords, type RelayOp } from "./relay-rules";

vi.mock("@/lib/db", () => ({}));
const { hideTalk } = await import("./relay");

const OP = Object.fromEntries((await import("@/lib/ops")).OPS.flatMap((o) => (o.risk === "undoable" && o.name.startsWith("dossier.") ? [o] : [])).map((o) => [o.name.slice(8), o]));
const BASE = "https://akashic.example.com";
const op = (o: Partial<RelayOp> = {}): RelayOp => ({ op: "dossier.create", status: "done", undoable: true, dossierId: "d1", dossierTitle: "冬の散歩", assets: 0, changed: { title: false, memo: false }, button: "", ...o });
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

  it("リンクは Akashic の企画だけ。2 つ以上なら決めない", () => {
    expect(linkedDossier(`${BASE}/studio/abcdefgh1/materials に入れて`, BASE)).toBe("abcdefgh1");
    expect(linkedDossier("https://evil.example.com/studio/abcdefgh1", BASE)).toBeNull();
    expect(linkedDossier(`${BASE}/studio/abcdefgh1 ${BASE}/studio/abcdefgh2`, BASE)).toBeNull();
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
