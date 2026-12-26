import { describe, expect, it } from "vitest";
import { checkMeta,
  bodyLines, checkEdit, circled, copiedFromPage, latestProposals, markUnsourced, placeAtCursor, placeProposal, proposalSpots, selectedLines, toAiText, unplaceProposal,
  type EditContext, type EditInput, type Proposal,
} from "./proposal";

const BODY = ["坂井新奈は帽子をもらった^[1]", "", "- 色は赤^[2@1:05]", "- サイズは M", "", "<!-- 関連メディア -->", "| 表 |"].join("\n");
const ctx = (over: Partial<EditContext> = {}): EditContext => ({
  lines: bodyLines(BODY),
  citations: new Map([[1, "blog"], [2, "video"], [3, null]]),
  isOpened: (id) => ["blog", "video"].includes(id),
  label: (id) => `題名 ${id}`,
  moments: (id) => (id === "video" ? new Map([[65, "https://youtu.be/x?t=65"], [754, "https://youtu.be/x?t=754"]]) : undefined),
  page: (id) => (id === "w1" ? { url: "https://example.com/a", title: "番組のページ", quotes: [] } : undefined),
  titles: new Set(["ある記事"]),
  ...over,
});
const ok = (e: EditInput, c = ctx()) => {
  const r = checkEdit(e, c);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const error = (e: EditInput, c = ctx()) => {
  const r = checkEdit(e, c);
  return r.ok ? null : r.error;
};
const proposal = (n: number, v: ReturnType<typeof ok>, over: Partial<Proposal> = {}): Proposal => ({ ...v, n, copies: [], state: "open", ...over });

describe("ネットのページを出典にする", () => {
  it("この会話で見つけたページだけ。題と URL はサーバーの控えから入り、直すときは元の書き方に戻る", () => {
    const v = ok({ after: 1, text: "番組は 4 月に始まった^[web:w1]。帽子の話もした^[asset:blog]^[web:w1]" });
    expect(v.text).toBe("番組は 4 月に始まった^[1]。帽子の話もした^[2]^[1]");
    expect(v.sources[0]).toEqual({ no: 1, assetId: null, webId: "w1", label: "番組のページ", url: "https://example.com/a" });
    expect(toAiText(v)).toBe("番組は 4 月に始まった^[web:w1]。帽子の話もした^[asset:blog]^[web:w1]");
    expect(error({ after: 1, text: "始まった^[web:zzz]" })).toContain("見つけていません");
    expect(error({ after: 1, text: "始まった https://example.com/a ^[web:w1]" })).toContain("URL は書けません");
  });
  it("ページの文を長く写したら見つける。空白・記号・脚注を挟んでも同じ。短い重なりと、もとからある文は数えない", () => {
    const page = "この番組は日向坂46のメンバーがさまざまな企画に挑戦する様子をお届けする三十分間のバラエティ番組です。";
    expect(copiedFromPage(`前置き。この番組は、日向坂46のメンバーが さまざまな企画に^[1]挑戦する様子をお届けする三十分間の番組`, [page])).not.toBeNull();
    expect(copiedFromPage("日向坂46のメンバーが企画に挑戦するバラエティ番組", [page])).toBeNull();
    expect(copiedFromPage(page, [page], page)).toBeNull();
  });
});

describe("AI の案の検査", () => {
  it("開いた素材だけを出典にできる", () => {
    expect(ok({ after: 1, text: "ブログで話した^[asset:blog]" })).toMatchObject({ text: "ブログで話した^[1]", sources: [{ no: 1, assetId: "blog", label: "題名 blog" }], check: null });
    expect(error({ after: 1, text: "話した^[asset:other]" })).toContain("まだ中身を開いていません");
    expect(error({ after: 1, text: "話した^[3]" })).toContain("使えません");
    expect(error({ after: 1, text: "話した^[9]" })).toContain("使えません");
    expect(error({ after: 1, text: "話した^[blog]" })).toContain("書き方が違います");
  });
  it("時刻は字幕にあるものだけ。5 秒までのずれは字幕の時刻に寄せる", () => {
    expect(ok({ after: 1, text: "話した^[asset:video@12:36]" })).toMatchObject({ sources: [{ at: 754, url: "https://youtu.be/x?t=754" }] });
    expect(error({ after: 1, text: "話した^[asset:video@20:00]" })).toContain("字幕にありません");
    expect(error({ after: 1, text: "話した^[asset:blog@1:05]" })).toContain("字幕にありません");
  });
  it("書き直す行に元からある番号は残し、ほかの行の番号は開いた素材なら出典にする", () => {
    expect(ok({ from: 3, text: "- 色は赤だった^[2@1:05]" })).toMatchObject({ kind: "replace", original: "- 色は赤^[2@1:05]", text: "- 色は赤だった^[E2@1:05]", sources: [] });
    expect(ok({ from: 4, text: "- サイズは M だった^[1]" })).toMatchObject({ text: "- サイズは M だった^[1]", sources: [{ no: 1, assetId: "blog" }] });
  });
  it("出典の無い文に「（要確認）」を付ける。変えていない行・見出しには付けない", () => {
    const v = ok({ from: 4, text: "- サイズは M\n- 値段は 3,000 円" });
    expect(v.text).toBe("- サイズは M\n- 値段は 3,000 円（要確認）");
    expect(v.check).toContain("出典の無い文");
    expect(markUnsourced("## 見出し\n\n前の文。後の文^[1]", "").added).toBe(false);
    expect(markUnsourced("前の文^[1]。出典の後ろに続く別の事実", "").added).toBe(true);
    expect(markUnsourced("- 親の項目\n\t- 子^[1]", "").added).toBe(false);
  });
  it("機械の作る行・表・HTML・本文に無い URL は書けない。実在しない記事へのリンクはただの文にする", () => {
    expect(error({ from: 7, text: "x^[1]" })).toContain("機械が作る");
    for (const text of ["<script>x</script>", "| a |", "![x](y)", "{{場所:1}}"]) expect(error({ after: 1, text }), text).toContain("書けません");
    expect(error({ after: 1, text: "[ここ](https://evil.example/)^[asset:blog]" })).toContain("URL");
    expect(ok({ after: 1, text: "[[ある記事]] と [[無い記事]]^[asset:blog]" }).text).toBe("[[ある記事]] と 無い記事^[1]");
  });
  it("無い行は断る", () => {
    for (const e of [{ from: 8, text: "x" }, { from: 2, text: "x" }, { from: 3, to: 2, text: "x" }, { after: 9, text: "x" }]) expect(error(e)).not.toBeNull();
  });
  it("前の案は、AI の書き方に戻して見せる", () => {
    const v = ok({ from: 3, text: "- 赤^[2@1:05]で大きい^[asset:video@12:34]" });
    expect(toAiText(v)).toBe("- 赤^[2@1:05]で大きい^[asset:video@12:34]");
  });
});

it("テンプレートの決まり文句には「要確認」を付けない。事実の文には付ける", () => {
  const text = (t: string) => ok({ after: 1, text: t }).text;
  for (const t of ["坂井新奈は餃子を食べた^[asset:blog]。本記事では坂井新奈のブログでの言及をもとにまとめる。", "坂井新奈が好きなお寿司のネタについてまとめる。", "坂井新奈ブログでの名言を紹介する。", "二人は映画を観た^[asset:blog]。本記事では金村美玖と坂井新奈それぞれのブログ、およびTalkでの言及をもとにまとめる。", "二人は映画を観た^[asset:blog]。本記事では金村美玖と坂井新奈それぞれのブログ、およびトークでの言及をもとにまとめる。"]) expect(text(t), t).not.toContain("要確認");
  for (const t of ["坂井新奈は餃子が好き。ブログでの言及をもとにまとめる。", "坂井新奈は毎年、母に花を紹介する。", "坂井新奈は2025年5月に餃子を食べ、泣いたことについてまとめる。", "坂井新奈は餃子を食べ、ブログをもとにまとめる。"]) expect(text(t), t).toContain("要確認");
  const same = "坂井新奈は餃子が好き。ブログでの言及をもとにまとめる。";
  expect(ok({ from: 1, to: 2, text: `${same}\n赤い^[asset:blog]` }, ctx({ lines: [same, "赤い"] })).text, "元からそのままの行").not.toContain("要確認");
});

describe("本文に入れる場所", () => {
  const apply = (body: string, p: Proposal, all: Proposal[] = [p]) => {
    const s = placeProposal(body, p, p.text, all)!;
    p.state = "inserted";
    p.applied = p.kind === "replace" ? s.text : p.text;
    return body.slice(0, s.from) + s.text + body.slice(s.to);
  };
  const back = (body: string, p: Proposal) => {
    const s = unplaceProposal(body, p)!;
    return body.slice(0, s.from) + s.text + body.slice(s.to);
  };

  it("書き直し・足す・元に戻すで、ほかの行は変わらない", () => {
    const a = proposal(1, ok({ from: 4, text: "- 大きさは M^[asset:blog]" }));
    const b = proposal(2, ok({ after: 1, text: "動画でも話した^[asset:video]" }));
    const c = proposal(3, ok({ after: 3, text: "- 形は丸い^[asset:blog]" }));
    let body = BODY;
    for (const p of [a, b, c]) body = apply(body, p, [a, b, c]);
    expect(body.split("\n").slice(0, 7)).toEqual([
      "坂井新奈は帽子をもらった^[1]", "", "動画でも話した^[1]", "", "- 色は赤^[2@1:05]", "- 形は丸い^[1]", "- 大きさは M^[1]",
    ]);
    for (const p of [b, a, c]) body = back(body, p);
    expect(body).toBe(BODY);
  });
  it("頼んだ後に行が変わっていたら、入れない。動いただけなら入る", () => {
    const p = proposal(1, ok({ from: 4, text: "- 大きさは M^[asset:blog]" }));
    expect(placeProposal(BODY.replace("サイズは M", "サイズは L"), p, p.text)).toBeNull();
    expect(placeProposal(`先頭に 1 行\n${BODY}`, p, p.text)).not.toBeNull();
    const twice = BODY.replace("- 色は赤^[2@1:05]", "- サイズは M");
    expect(placeProposal(`x\n${twice}`, p, p.text), "同じ行が 2 つになったら決められない").not.toEqual(placeProposal(BODY, p, p.text));
    const add = proposal(2, ok({ after: 1, text: "足す文^[asset:blog]" }));
    expect(placeProposal(BODY.replace("帽子", "かばん"), add, add.text)).toBeNull();
  });
  it("空の本文には、押した順によらず番号の順に並ぶ", () => {
    const empty = ctx({ lines: [] });
    const ps = [1, 2, 3].map((n) => proposal(n, ok({ after: 0, text: `段落 ${n}^[asset:blog]` }, empty)));
    let body = "";
    for (const i of [1, 2, 0]) body = apply(body, ps[i], ps);
    expect(body).toBe("段落 1^[1]\n\n段落 2^[1]\n\n段落 3^[1]");
    const written = proposal(4, ok({ after: 0, text: "段落^[asset:blog]" }, empty));
    expect(placeProposal("人が書きはじめた", written, written.text), "空だった本文に人が書いていたら入れない").toBeNull();
  });
  it("空の本文への案は、間の案を直して場所が決まり直しても、番号の順に入る", () => {
    const empty = ctx({ lines: [] });
    const [a, , c] = [1, 2, 3].map((n) => proposal(n, ok({ after: 0, text: `段落 ${n}^[asset:blog]` }, empty)));
    let body = apply("", a, [a, c]);
    const b = proposal(2, ok({ after: 1, text: "短い^[asset:blog]" }, ctx({ lines: bodyLines(body) })));
    const all = [a, b, c];
    body = apply(body, b, all);
    body = apply(body, c, all);
    expect(body).toBe("段落 1^[1]\n\n短い^[1]\n\n段落 3^[1]");
  });
  it("入れた文を人が直したら、元に戻さない", () => {
    const p = proposal(1, ok({ from: 4, text: "- 大きさは M^[asset:blog]" }));
    const body = apply(BODY, p).replace("大きさ", "おおきさ");
    expect(unplaceProposal(body, p)).toBeNull();
  });
  it("メモの行が見出し・段落・引用に変わるときは、隣の行と空行で分ける", () => {
    const memo = ctx({ lines: ["帽子をもらった", "赤い", "大事にするって"] });
    const ps = [
      proposal(1, ok({ from: 1, text: "坂井新奈は帽子をもらった^[asset:blog]。" }, memo)),
      proposal(2, ok({ from: 2, text: "## 色\n\n- 赤い帽子^[asset:blog]" }, memo)),
      proposal(3, ok({ from: 3, text: "- 大事にすると述べた^[asset:blog]" }, memo)),
    ];
    let body = "帽子をもらった\n赤い\n大事にするって";
    for (const p of ps) body = apply(body, p, ps);
    expect(body).toBe("坂井新奈は帽子をもらった^[1]。\n\n## 色\n\n- 赤い帽子^[1]\n- 大事にすると述べた^[1]");
    for (const i of [1, 0, 2]) body = back(body, ps[i]);
    expect(body, "足した空行も戻る").toBe("帽子をもらった\n赤い\n大事にするって");
    const said = ctx({ lines: ["え？", "笑った"] });
    const q = [proposal(1, ok({ from: 1, text: "> え？^[asset:blog]" }, said)), proposal(2, ok({ from: 2, text: "友達は笑った^[asset:blog]。" }, said))];
    expect(q.reduce((b, p) => apply(b, p, q), "え？\n笑った")).toBe("> え？^[1]\n\n友達は笑った^[1]。");
  });
  it("上に案が入ったあと、同じ行が 2 つあれば入れない。出典を足すだけなら空行を入れない", () => {
    const memo = ctx({ lines: ["帽子", "かわいい", "かわいい"] });
    const a = proposal(1, ok({ from: 1, text: "## 帽子" }, memo));
    const c = proposal(3, ok({ from: 3, text: "- 最後^[asset:blog]" }, memo));
    expect(placeProposal("帽子\nかわいい\nかわいい", c, c.text, [a, c])).not.toBeNull();
    const body = apply("帽子\nかわいい\nかわいい", a, [a, c]);
    expect(placeProposal(body, c, c.text, [a, c])).toBeNull();
    const cite = proposal(1, ok({ from: 1, text: "帽子をもらった。^[asset:blog]" }, ctx({ lines: ["帽子をもらった。", "赤い。"] })));
    expect(apply("帽子をもらった。\n赤い。", cite)).toBe("帽子をもらった。^[1]\n赤い。");
  });
  it("カーソルの行の後に入れる", () => {
    const at = (body: string, pos: number) => {
      const s = placeAtCursor(body, pos, "案");
      return body.slice(0, s.from) + s.text + body.slice(s.to);
    };
    expect([at("a\nb", 0), at("a\nb", 3), at("", 0)]).toEqual(["a\n\n案\n\nb", "a\nb\n\n案", "案"]);
  });
});

it("同じ番号は後の案が代わる。印は、まだ決めていない入れられる案だけに出す", () => {
  const v = ok({ from: 4, text: "- 大きさは M^[asset:blog]" });
  const set = (items: Proposal[]) => ({ dossierId: "d", articleId: null, items });
  const all = latestProposals([set([proposal(1, v), proposal(2, v)]), set([proposal(1, { ...v, text: "短い" })])]);
  expect(all.map((p) => [p.n, p.text])).toEqual([[1, "短い"], [2, v.text]]);
  expect(proposalSpots(BODY, [proposal(1, v), proposal(2, v, { state: "skipped" }), proposal(3, v, { copies: null })]).map((s) => s.label[0])).toEqual(["①"]);
  // 同じ所に出る案は、印を 1 つにまとめる (並べると 1 行に収まらない)
  expect(proposalSpots(BODY, [proposal(1, v), proposal(2, v)])).toHaveLength(1);
});

it("選んだ所の行番号と、丸の番号", () => {
  const from = BODY.indexOf("- 色");
  expect(selectedLines({ body: BODY, selection: { from, to: BODY.indexOf("\n\n<!--") } })).toMatchObject({ from: 3, to: 4 });
  expect(selectedLines({ body: BODY, selection: { from, to: from } })).toBeNull();
  expect([circled(1), circled(20), circled(21), circled(36), circled(51)]).toEqual(["①", "⑳", "㉑", "㊱", "(51)"]);
});

describe("タグ・時期の案", () => {
  const known = ["飲食店", "先輩"];
  it("既存のタグだけを残し、無い日付は落とす", () => {
    expect(checkMeta({ tags: ["先輩", " 先輩 ", "作ったタグ"], date: "2026-02-30", dateDisplay: " 2026年2月頃 ", title: "x" }, known, false)).toEqual({ tags: ["先輩"], date: null, dateDisplay: "2026年2月頃", title: null });
    expect(checkMeta({ date: "2024-02-29", title: "え？" }, known, true)).toEqual({ tags: [], date: "2024-02-29", dateDisplay: null, title: "え？" });
    expect(checkMeta({ tags: ["無い"], date: "2026年", dateDisplay: "" }, known, true)).toBeNull();
  });
});
