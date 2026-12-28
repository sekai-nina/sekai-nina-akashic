import { describe, expect, it } from "vitest";
import {
  cleanHitokoto, hitokotoError, hitokotoFingerprint, hitokotoFromAi, hitokotoNeedsCheck, hitokotoState, mergeImportedHitokoto, planHitokoto, publishableHitokoto,
} from "./hitokoto";
import { buildFrontmatter, parseArticle, toArticleColumns } from "./frontmatter";

const title = "好きなおでんの具";
const body = "坂井新奈の好きなおでんの具についてまとめる。\n\n- 一番は餅巾着^[1]\n- 大根も好き^[2@1:20]\n";
const hash = hitokotoFingerprint(title, body);
const snap = { type: "attribute", title, body, hitokoto: "一番は餅巾着", hitokotoBodyHash: hash };

describe("ひとことの形", () => {
  it("「なし」と空は、なし。両端の「」と句点は外す", () => {
    expect(["なし", "「なし」", " なし。", "", "  "].map(cleanHitokoto)).toEqual(["", "", "", "", ""]);
    expect([cleanHitokoto("「一番は餅巾着」"), cleanHitokoto("一番は\n餅巾着。"), cleanHitokoto("「はい」と「いいえ」")]).toEqual(["一番は餅巾着", "一番は 餅巾着", "「はい」と「いいえ」"]);
  });
  it("16 字まで (絵文字も 1 字)。脚注・リンクは入れない", () => {
    expect([hitokotoError("あ".repeat(16)), hitokotoError("🍢".repeat(16))]).toEqual([null, null]);
    expect(hitokotoError("あ".repeat(17))).toContain("16 字まで");
    expect([hitokotoError("餅巾着^[1]"), hitokotoError("[[餅巾着]]")].every(Boolean)).toBe(true);
  });
  it("AI の答え: なし と、使えない答えを分ける", () => {
    expect([hitokotoFromAi("なし"), hitokotoFromAi("一番は餅巾着"), hitokotoFromAi("あ".repeat(17)), hitokotoFromAi(""), hitokotoFromAi(null)]).toEqual(["", "一番は餅巾着", null, null, null]);
  });
});

describe("古いかもしれない", () => {
  const state = (b: string, t = title) => hitokotoState({ ...snap, title: t, body: b });
  it("空白・改行・句読点・脚注・箇条書きの記号・リンク先の直しでは外れない", () => {
    for (const b of [body.trim(), body.replace(/\n/g, "\r\n"), body.replace("- 一番", "* 一番 "), body.replace("^[1]", "^[3]^[4]"), body.replace("まとめる。", "まとめる"), body.replace("大根", "[[おでんの大根|大根]]"), body.replace("一番は", "**一番**は")]) expect(state(b), b).toBe("ok");
  });
  it("言葉・数・題が変われば外れる", () => {
    for (const b of [body.replace("餅巾着", "はんぺん"), `${body}- たまごも好き\n`, body.replace("一番", "二番")]) expect(state(b), b).toBe("stale");
    expect(state(body, "嫌いなおでんの具")).toBe("stale");
    // 数の間の記号は、消すと別の数になる
    expect(hitokotoFingerprint("熱", "36.5度")).not.toBe(hitokotoFingerprint("熱", "365度"));
    expect(hitokotoFingerprint("熱", "36度、平熱。")).toBe(hitokotoFingerprint("熱", "36度 平熱"));
  });
  it("サイトに出すのは、スナップで、確認済みで、古くなく、「なし」でないものだけ", () => {
    expect(publishableHitokoto(snap)).toBe("一番は餅巾着");
    for (const over of [{ type: "item" }, { hitokoto: "" }, { hitokoto: null, hitokotoBodyHash: null }, { hitokotoBodyHash: null }, { body: "別の本文" }]) expect(publishableHitokoto({ ...snap, ...over }), JSON.stringify(over)).toBeNull();
    expect([hitokotoNeedsCheck(snap), hitokotoNeedsCheck({ ...snap, hitokotoBodyHash: null }), hitokotoNeedsCheck({ ...snap, body: "別" }), hitokotoNeedsCheck({ ...snap, hitokoto: null }), hitokotoNeedsCheck({ ...snap, type: "item", body: "別" })]).toEqual([false, true, true, false, false]);
  });
});

describe("planHitokoto", () => {
  it("確認していない書き換えは未確認に戻り、サイトの中身も変わる", () => {
    expect(planHitokoto(snap, { value: "餅巾着と大根", confirm: false })).toEqual({ data: { hitokoto: "餅巾着と大根", hitokotoBodyHash: null }, changed: true, outputChanged: true });
    expect(planHitokoto(snap, { value: "餅巾着と大根", confirm: true })).toMatchObject({ data: { hitokotoBodyHash: hash }, outputChanged: true });
  });
  it("同じ値なら前の確認を残し、何も書かない", () => {
    expect(planHitokoto(snap, { value: snap.hitokoto, confirm: false })).toMatchObject({ changed: false, outputChanged: false });
  });
  it("なし・まだ書いていないに変えられる。未確認のままなら、サイトの中身は変わらない", () => {
    expect(planHitokoto(snap, { value: "", confirm: true })).toEqual({ data: { hitokoto: "", hitokotoBodyHash: hash }, changed: true, outputChanged: true });
    expect(planHitokoto(snap, { value: null, confirm: true }).data).toEqual({ hitokoto: null, hitokotoBodyHash: null });
    expect(planHitokoto({ ...snap, hitokoto: null, hitokotoBodyHash: null }, { value: "一番は餅巾着", confirm: false })).toMatchObject({ changed: true, outputChanged: false });
  });
});

describe("frontmatter の hitokoto", () => {
  const raw = `---\ntitle: ${title}\nshort_id: abc1234\ntype: attribute\ntags:\n  - おでん\nhitokoto: 一番は餅巾着\npublished_at: 2026-12-01\n---\n\n${body}`;
  const cols = toArticleColumns(parseArticle(raw), "attribute/x.md");
  it("読むと確認済みになり、書き戻すと同じ", () => {
    expect(cols).toMatchObject({ hitokoto: "一番は餅巾着", hitokotoBodyHash: hash });
    expect(cols.frontmatterExtra ?? {}).not.toHaveProperty("hitokoto");
    expect(buildFrontmatter({ ...cols, sources: [] } as never).frontmatter).toMatchObject({ hitokoto: "一番は餅巾着" });
  });
  it("未確認・古い・なし・スナップ以外・本文が渡らないときは、欄ごと書かない", () => {
    for (const over of [{ hitokotoBodyHash: null }, { body: "別の本文" }, { hitokoto: "" }, { hitokoto: null }, { type: "item" }, { body: undefined }]) expect(buildFrontmatter({ ...cols, sources: [], ...over } as never).frontmatter, JSON.stringify(over)).not.toHaveProperty("hitokoto");
  });
  it("取り込み: ファイルに無いだけなら DB のものを残し、書き換えられていればファイルのもの", () => {
    const none = { hitokoto: null, hitokotoBodyHash: null };
    expect(mergeImportedHitokoto({ hitokoto: "", hitokotoBodyHash: "h" }, none)).toEqual({ hitokoto: "", hitokotoBodyHash: "h" });
    expect(mergeImportedHitokoto({ hitokoto: "古い", hitokotoBodyHash: "h" }, { hitokoto: "新しい", hitokotoBodyHash: "n" })).toEqual({ hitokoto: "新しい", hitokotoBodyHash: "n" });
  });
});
