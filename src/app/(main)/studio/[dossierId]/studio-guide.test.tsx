// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import type { ArticleTemplate } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticlePreview } from "@/lib/meetgreet/types";
import type { BudgetView } from "@/lib/fitan/types";
import { GUIDE_ROWS, NO_FACTS, type GuideFacts } from "@/lib/article-workflow/shape-guide";

/**
 * 記事の形の案内が、本文に決して混ざらないこと (控え・保存・プレビュー・公開・ふぃたんに渡す本文) と、
 * 書いてある文がどの操作でも残ることを、本物のエディタで確かめる
 */

const mocks = vi.hoisted(() => ({ previewBody: vi.fn(), update: vi.fn() }));
vi.mock("@/app/(main)/articles/[shortId]/edit/image-actions", () => ({}));
vi.mock("@/app/(main)/dossiers/[id]/article/actions", () => ({ previewDossierDraftAction: vi.fn(), saveDossierArticleAction: vi.fn(), saveMergeAction: vi.fn(), setTemplateAction: vi.fn() }));
vi.mock("@/app/(main)/articles/actions", () => ({ addAssetToArticleAction: vi.fn(), addWebSourceToArticleAction: vi.fn() }));
vi.mock("@/app/(main)/articles/[shortId]/edit/actions", () => ({ previewArticleAction: mocks.previewBody, updateArticleAction: mocks.update }));
vi.mock("./actions", () => ({ studioAssistAction: vi.fn() }));

import { ArticleEditor } from "@/app/(main)/articles/[shortId]/edit/article-editor";
import { fitanActions, useFitan } from "@/components/fitan/store";
import { StudioAiAssist } from "./ai-assist";
import { draftKey, readDraft } from "./draft-storage";
import { MachineStart } from "./machine-start";
import { StudioDraft } from "./studio-draft";
import { StudioShell } from "./studio-shell";

const FACTS: GuideFacts = { ...NO_FACTS, materials: 2 };
const BUDGET: BudgetView = { percent: 0, usedUsd: 0, limitUsd: 20, exhausted: false, writeExhausted: false, resetsOn: "2027-01-01" };
const previewOf = (assets: string[]): ArticlePreview => ({
  mode: "create", title: "【試し】", body: "", digest: `d:${assets.join()}`, addedLines: [], droppedByClearance: 0, additions: [], excluded: [], empty: false, shortId: null, ai: null, aiDraft: null,
  newSources: assets.map((a, i) => ({ sourceNo: i + 1, assetId: a, label: `素材 ${a}`, url: null })) as ArticlePreview["newSources"],
});

let host: HTMLDivElement;
let root: Root;
/** ペーンが読む本文 (描き直しのたびに写す) */
let paneBodies: string[] = [];
const PaneProbe = () => {
  const { studio } = useFitan();
  if (studio) paneBodies.push(studio.body, studio.adapter().getBody());
  return null;
};

const preview = vi.fn();
const save = vi.fn();
const fitanState = { current: BUDGET as BudgetView | null };

function draft(template: ArticleTemplate | null, facts = FACTS) {
  return (
    <StudioShell studio={{ dossierId: "d1", title: "【試し】", articleId: null }} header={null} materials={null} hasSide={false} fitan={fitanState.current}>
      <StudioDraft dossierId="d1" title="【試し】" template={template} facts={facts} actions={{ preview, save }} />
      <PaneProbe />
    </StudioShell>
  );
}
const render = async (node: React.ReactNode) => {
  await act(async () => root.render(node));
  await settle();
};
const settle = (ms = 5) => act(async () => new Promise((r) => setTimeout(r, ms)));
const editor = () => EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
const text = () => editor().state.doc.toString();
const type = (s: string) => act(async () => editor().dispatch({ changes: { from: 0, to: text().length, insert: s }, userEvent: "input" }));
const buttons = (name: string | RegExp) => [...host.querySelectorAll("button")].filter((b) => (typeof name === "string" ? (b.textContent ?? "").includes(name) : name.test(b.textContent ?? "")));
const click = async (b: HTMLElement | undefined) => {
  expect(b).toBeDefined();
  await act(async () => b!.click());
  await settle();
};
const guide = () => host.querySelector<HTMLElement>('[aria-label^="記事の形の案内"]');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = () => {};
  localStorage.clear();
  paneBodies = [];
  fitanState.current = BUDGET;
  preview.mockReset().mockResolvedValue({ ok: true, preview: previewOf(["a", "b"]) });
  save.mockReset().mockResolvedValue({ ok: true, sources: 1 });
  mocks.previewBody.mockReset().mockResolvedValue({ html: "", audit: { missingSources: [], unreferenced: [], numericWikiLinks: [], brokenLinks: [] } });
  mocks.update.mockReset().mockResolvedValue({ saved: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  fitanActions.compose(null);
  fitanActions.setBudget(null);
});

describe("案内は本文に入らない", () => {
  const templates = (Object.keys(GUIDE_ROWS) as ArticleTemplate[]).filter((t) => GUIDE_ROWS[t].some((r) => r.kind !== "machine" && !r.optional));

  it.each(templates)("%s: 控え・保存・ふぃたんに渡す本文は、書いた文だけ", async (template) => {
    await render(draft(template));
    expect(guide()).not.toBeNull();
    expect(guide()!.closest("[contenteditable=true]")).toBeNull();
    expect(text()).toBe("");
    expect(readDraft("d1")?.body).toBe("");

    const memo = "ぬいぐるみをもらった^[1]";
    await type(memo);
    await settle(250);
    expect(guide()).not.toBeNull();
    expect(readDraft("d1")?.body).toBe(memo);
    expect(new Set(paneBodies)).toEqual(new Set(["", memo]));

    await click(buttons("保存（記事を作る）")[0]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][4].body).toBe(memo);
    expect(localStorage.getItem(draftKey("d1"))).toBeNull();
  });

  it("行を押して入るのは記号だけ。今ある文は変わらない", async () => {
    await render(draft("outing"));
    await type("雑なメモ\n二行目");
    await click(buttons("その章の箇条書き")[0]);
    expect(text()).toBe("雑なメモ\n二行目\n\n- ");
    expect(editor().state.selection.main.head).toBe(text().length);
    await click(buttons(/^章/)[0]);
    expect(text()).toBe("雑なメモ\n二行目\n\n- \n\n## ");
  });

  it("記事のエディタ: 送る本文・プレビュー・ふぃたんに渡す本文は、書いた文だけ", async () => {
    const values = { title: "題", type: "", tags: [], date: "", dateMode: "", dateDisplay: "", body: "元の本文^[1]" } as unknown as Parameters<typeof ArticleEditor>[0]["initial"];
    await render(
      <StudioShell studio={{ dossierId: "d1", title: "題", articleId: "x" }} header={null} materials={null} hasSide fitan={BUDGET}>
        <ArticleEditor
          shortId="s" updatedAt="2026-12-27T00:00:00Z" initial={values} tagOptions={[]} extraKeys={[]} sources={[]} initialPlaces={[]} placeOptions={[]} linkCandidates={[]} initialRelated={[]} backlinks={[]} needsReview={false} initialHitokoto={{ hitokoto: null, hitokotoBodyHash: null }}
          studio={{ dossierId: "d1", articleId: "x", side: null, shape: "outing", aboveBody: <StudioAiAssist dossierId="d1" articleId="x" articleTitle="題" sources={[]} savedBody="元の本文^[1]" template="outing" materials={1} /> }}
        />
        <PaneProbe />
      </StudioShell>,
    );
    expect(guide()).not.toBeNull();
    const hidden = () => host.querySelector<HTMLInputElement>('input[name="body"]')!.value;
    expect(hidden()).toBe("元の本文^[1]");
    await type("直した本文^[1]\n\n## 帰り道\n");
    await settle(250);
    expect(hidden()).toBe("直した本文^[1]\n\n## 帰り道\n");
    expect(new Set(paneBodies)).toEqual(new Set(["", "元の本文^[1]", hidden()]));
    const tab = buttons("プレビュー")[0];
    await act(async () => tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
    await click(tab);
    expect(mocks.previewBody.mock.calls[0]?.[1]).toBe(hidden());

    // 中身の無い見出しは、保存の前に聞く。聞いている間は送らず、控えも消さない
    const form = host.querySelector("form")!;
    await settle(550);
    await act(async () => form.requestSubmit());
    expect(mocks.update).not.toHaveBeenCalled();
    expect(localStorage.getItem("akashic:draft:article:s")).toContain("帰り道");
    await click(buttons("消して保存")[0]);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect((mocks.update.mock.calls[0][2] as FormData).get("body")).toBe("直した本文^[1]\n");
  });
});

describe("場所のカード (おでかけ)", () => {
  const spot = (name: string, over: object = {}) => ({ name, placeId: null, lat: 35, lng: 139, address: null, googleMapsUrl: null, ...over });
  const facts = { ...FACTS, places: [spot("みんみん亭", { placeId: "p1" }), spot("どこかの海", { placeId: "p2" }), spot("名前だけの店", { placeId: "p3", lat: null, lng: null })], hiddenPlaces: 1 };
  const plan = () => [...host.querySelectorAll('[aria-label="場所のカードが入る所"] p')].map((p) => p.textContent);
  const BODY = "## 餃子\n\n- みんみん亭で食べた";

  it("保存の前に、いまの本文でどこに入るかを出し、見せた場所と外した場所を保存に渡す", async () => {
    await render(draft("outing", facts));
    expect(plan()[0]).toBe("みんみん亭本文を書くと、その場所の話が出る章の下に入る");
    await type(BODY);
    expect(plan()).toEqual([
      "みんみん亭「餃子」の章の下に入る",
      "どこかの海どの章の話か決められないので、最後に「場所」の章を作って入れる",
      "名前だけの店カードにできない（座標・住所・Google マップの URL のどれも無い）",
    ]);
    expect(guide()!.textContent).toContain("ほかに 1 件は、機密が高いか名前が無いので");
    await click(host.querySelector<HTMLElement>('[aria-label="どこかの海のカードを入れない"]')!);
    expect(plan()[1]).toBe("どこかの海入れない");
    expect(text()).toBe(BODY);
    await click(buttons("保存（記事を作る）")[0]);
    expect(save.mock.calls[0][4].body).toBe(BODY);
    expect(save.mock.calls[0][7]).toEqual({ shown: ["みんみん亭", "どこかの海", "名前だけの店"], skip: ["どこかの海"] });
  });

  it("聖地に登録していない場所にだけ、サイトに出ないことを添える", async () => {
    await render(draft("outing", { ...facts, places: [facts.places[0], spot("登録していない店")] }));
    expect(plan().map((t) => t!.includes("聖地に登録するまで、サイトには出ません"))).toEqual([false, true]);
  });

  it("本文から消したカードの行は、自動で戻さない。動かしただけなら置いた所のまま", async () => {
    await render(draft("outing", facts));
    await type(`{{場所:1}}\n\n${BODY}`);
    expect(plan()[0]).toBe("みんみん亭本文にあるので、足さない");
    await type(BODY);
    expect(plan()[0]).toBe("みんみん亭入れない");
    await type(`${BODY}\n\n{{場所:1}}`);
    expect(plan()[0]).toBe("みんみん亭本文にあるので、足さない");
    await type(BODY);
    await click(host.querySelector<HTMLElement>('[aria-label="みんみん亭のカードを入れる"]')!);
    expect(plan()[0]).toBe("みんみん亭「餃子」の章の下に入る");
  });
});

describe("書いた文を失わない", () => {
  it("種類を選ぶ前に書いた文は、選んでも・変えても残る。出典の番号は付け替わる", async () => {
    await render(draft(null));
    expect(preview).not.toHaveBeenCalled();
    expect(guide()).toBeNull();
    expect(buttons("保存（記事を作る）")[0].disabled).toBe(true);
    await type("先に書いたメモ");
    await render(draft("item"));
    expect(text()).toBe("先に書いたメモ");
    expect(guide()!.textContent).toContain("購入リンク");
    await type("先に書いたメモ^[1]");
    preview.mockResolvedValue({ ok: true, preview: previewOf(["z", "a"]) });
    await render(draft("outing"));
    expect(text()).toBe("先に書いたメモ^[2]");
    expect(guide()!.textContent).toContain("地図のカード");
    expect(guide()!.textContent).not.toContain("購入リンク");
  });

  it("エディタの無い種類に移っても、書いた文を見せて、戻すと続きから書ける", async () => {
    await render(draft("item"));
    await type("消えては困るメモ");
    await render(
      <StudioShell studio={{ dossierId: "d1", title: "t", articleId: null }} header={null} materials={null} hasSide={false} fitan={BUDGET}>
        <MachineStart dossierId="d1" title="t" template="quote_blog" facts={FACTS} />
      </StudioShell>,
    );
    expect(host.textContent).toContain("前に書いていた本文が、この端末に残っています");
    expect(host.textContent).toContain("消えては困るメモ");
    expect(guide()!.textContent).toContain("抜粋 0 件");
    await render(draft("outing"));
    expect(text()).toBe("消えては困るメモ");
  });

  it("記事に入れた書きかけは、保存できるまで控えを消さない。分からない番号は文字で残す", async () => {
    const body = "作る前に書いたメモ^[9]";
    localStorage.setItem(draftKey("d1"), JSON.stringify({ v: 2, preview: previewOf([]), body, fromAi: false, extras: [] }));
    const article = (saved: string, key: string) => (
      <StudioShell studio={{ dossierId: "d1", title: "題", articleId: "x" }} header={null} materials={null} hasSide fitan={BUDGET}>
        <ArticleEditor
          key={key} shortId="s" updatedAt={key} initial={{ title: "題", type: "", tags: [], date: "", dateMode: "", dateDisplay: "", body: saved } as never} tagOptions={[]} extraKeys={[]} sources={[]} initialPlaces={[]} placeOptions={[]} linkCandidates={[]} initialRelated={[]} backlinks={[]} needsReview={false} initialHitokoto={{ hitokoto: null, hitokotoBodyHash: null }}
          studio={{ dossierId: "d1", articleId: "x", side: null, shape: "meetgreet", aboveBody: <StudioAiAssist dossierId="d1" articleId="x" articleTitle="題" sources={[]} savedBody={saved} template="meetgreet" materials={1} /> }}
        />
      </StudioShell>
    );
    await render(article("機械の文", "1"));
    await click(buttons("本文の最後に入れる")[0]);
    expect(text()).toBe("機械の文\n\n作る前に書いたメモ（出典 9 不明）");
    expect(readDraft("d1")?.body).toBe(body);
    // 保存せずに開き直した: また出る
    await render(article("機械の文", "2"));
    expect(buttons("本文の最後に入れる")).toHaveLength(1);
    await click(buttons("本文の最後に入れる")[0]);
    // 保存できた: 控えを消す
    await render(article(text(), "3"));
    expect(buttons("本文の最後に入れる")).toHaveLength(0);
    expect(readDraft("d1")).toBeNull();
  });

  it("「使わない」は行を隠すだけ。戻せる", async () => {
    await render(draft("item"));
    await type("メモ");
    await click(host.querySelector<HTMLElement>('[aria-label="冒頭の文を使わない"]')!);
    expect(buttons(/^冒頭の文/)).toHaveLength(0);
    expect(text()).toBe("メモ");
    await click(buttons("1 行を戻す")[0]);
    expect(buttons(/^冒頭の文/)).toHaveLength(1);
  });

  it("変換中は案内の行が増減しない", async () => {
    await render(draft("attribute"));
    const box = host.querySelector("[data-editor-box]")!;
    const before = guide()!.textContent;
    await act(async () => box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await type("- 事実^[1]");
    expect(guide()!.textContent).toBe(before);
    await act(async () => box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
    expect(guide()!.textContent).not.toBe(before);
  });
});

describe("頼む入口", () => {
  it("ふぃたんを使えれば「ふぃたんに頼む」だけ。押すと、いまの状態に合う頼みが入る", async () => {
    let composed: string | null = null;
    const Probe = () => ((composed = useFitan().compose ?? composed), null);
    await render(<>{draft("item")}<Probe /></>);
    expect(host.textContent).not.toContain("AI に頼む");
    expect(host.textContent).not.toContain("テンプレートどおりに AI に書かせる");
    await click(buttons("ふぃたんに頼む")[0]);
    expect(composed).toBe("この素材で、この形に書いて");
    await type("雑なメモ");
    await click(buttons("ふぃたんに頼む")[0]);
    expect(composed).toBe("メモをこの形に整えて");
  });

  it.each([
    ["使えない人・止めているとき", null, null],
    ["開いたときに今月の残りが無い", { ...BUDGET, writeExhausted: true }, null],
    ["使っている間に無くなった", BUDGET, { ...BUDGET, writeExhausted: true }],
  ])("%s: 今までの「AI に頼む」を出す", async (_name, atOpen, later) => {
    fitanState.current = atOpen;
    fitanActions.setBudget(later);
    await render(draft("item"));
    expect(host.textContent).toContain("AI に頼む");
    expect(host.textContent).toContain("テンプレートどおりに AI に書かせる");
    expect(buttons("ふぃたんに頼む")).toHaveLength(0);
  });
});
