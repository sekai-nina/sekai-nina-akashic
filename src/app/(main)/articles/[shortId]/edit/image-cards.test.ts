// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { deleteCharBackward, history, moveLineDown, moveLineUp, undo } from "@codemirror/commands";
import { formatChange } from "./markdown-editor";
import { addImages, firstCursor, imageCards, sendingImages, type ImageResult } from "./image-cards";

vi.mock("@/app/(main)/articles/[shortId]/edit/image-actions", () => ({}));

// jsdom には、文字の大きさを測る機能が無い
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const U = "https://img.example.com/articles/u/0a.webp";
const V = "https://img.example.com/articles/u/0b.webp";
const F = `![犬](${U})\n*犬*`;
let view: EditorView;
const open = (doc: string, at = firstCursor(doc)) => {
  view = new EditorView({ parent: document.body, state: EditorState.create({ doc, selection: { anchor: at }, extensions: [history(), imageCards] }) });
  return view;
};
afterEach(() => view.destroy());
const text = () => view.state.doc.toString();
const head = () => view.state.selection.main.head;
const type = (s: string, at = head()) => view.dispatch({ changes: { from: at, insert: s }, selection: { anchor: at + s.length }, userEvent: "input.type" });
const cards = () => [...view.dom.querySelectorAll<HTMLElement>(".cm-figure-placed")];
const press = (label: string, n = 0) => cards()[n].querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();

it("カーソルはカードの端に止まらず、進む向きの行へ移る。行が無ければ足す", () => {
  const doc = `一\n\n${F}\n\n二`;
  open(doc, 2);
  view.dispatch({ selection: { anchor: 3 } });
  expect(head()).toBe(3 + F.length + 1);
  view.dispatch({ selection: { anchor: 3 + F.length } });
  expect(head()).toBe(2);
  expect(text()).toBe(doc);
  view.destroy();
  open(F, 0);
  view.dispatch({ selection: { anchor: F.length } });
  expect([text(), head()]).toEqual([`${F}\n`, F.length + 1]);
  view.dispatch({ selection: { anchor: 0 } });
  expect([text(), head()]).toEqual([`\n${F}\n`, 0]);
});

it("カードの端で打っても、画像の行に混ざらない", () => {
  open(F, 0);
  type("前", 0);
  expect(text()).toBe(`前\n${F}`);
  type("後", text().length);
  expect(text()).toBe(`前\n${F}\n後`);
});

it("カードのすぐ下で消すと画像を選び、もう一度で画像だけ消える。元に戻せる", () => {
  const doc = `一\n\n${F}\n二`;
  open(doc, 3 + F.length + 1);
  deleteCharBackward(view);
  expect(text()).toBe(doc);
  expect(cards()[0].classList).toContain("cm-figure-selected");
  deleteCharBackward(view);
  expect(text()).toBe("一\n\n\n二");
  undo(view);
  expect(text()).toBe(doc);
});

it("説明の欄に打っても欄は作り直されず、本文が変わる。元に戻すと欄も戻る", () => {
  open(`${F}\n\n二`);
  const input = cards()[0].querySelector("input")!;
  input.focus();
  for (const v of ["", "白い*犬"]) {
    input.value = v;
    input.dispatchEvent(new Event("input"));
    expect(document.activeElement).toBe(input);
  }
  expect(text()).toBe(`![白い*犬](${U})\n*白い\\*犬*\n\n二`);
  input.blur();
  undo(view);
  expect(text()).toBe(`${F}\n\n二`);
  expect(cards()[0].querySelector("input")!.value).toBe("犬");
});

it("上へ・下へ・消す", () => {
  open(`一\n\n${F}\n\n二`);
  press("画像を上へ");
  expect(text()).toBe(`${F}\n\n一\n\n二`);
  expect(cards()[0].querySelector<HTMLButtonElement>(".cm-figure-up")!.disabled).toBe(true);
  press("画像を下へ");
  press("画像を下へ");
  expect(text()).toBe(`一\n\n二\n\n${F}`);
  press("画像を消す");
  expect(text()).toBe("一\n\n二\n");
  undo(view);
  expect(text()).toBe(`一\n\n二\n\n${F}`);
});

it("上げている間は本文を変えない。1 枚が失敗しても残りは頼んだ順に入り、もう一度で間に入る", async () => {
  open("一\n\n二", 1);
  const settle: ((r: ImageResult) => void)[] = [];
  const job = (name: string) => ({ name, preview: null, run: () => new Promise<ImageResult>((r) => settle.push(r)) });
  const tick = () => new Promise((r) => setTimeout(r));
  addImages(view, [job("a"), job("b")]);
  expect([text(), sendingImages(view.state)]).toEqual(["一\n\n二", 2]);
  settle[0]({ ok: false, error: "だめ" });
  await tick();
  expect(view.dom.querySelector(".cm-figure-failed")!.textContent).toContain("だめ");
  type("つづき");
  settle[1]({ ok: true, url: V });
  await tick();
  expect([text(), sendingImages(view.state)]).toEqual([`一つづき\n\n![](${V})\n\n二`, 0]);
  view.dom.querySelector<HTMLButtonElement>(".cm-figure-waiting .chip")!.click();
  settle[2]({ ok: true, url: U, caption: "犬" });
  await tick();
  expect(text()).toBe(`一つづき\n\n${F}\n\n![](${V})\n\n二`);
  expect(view.dom.querySelector(".cm-figure-waiting")).toBeNull();
});

it("白紙に入れると、カーソルは画像の下へ移る", async () => {
  open("");
  addImages(view, [{ name: "a", preview: null, run: async () => ({ ok: true, url: U, caption: "犬" }) }]);
  await new Promise((r) => setTimeout(r));
  expect([text(), head()]).toEqual([`${F}\n\n`, F.length + 2]);
});

it("行を動かすキーで、画像と説明の間に行を割り込ませない", () => {
  const doc = `一\n${F}\n二`;
  open(doc, 0);
  moveLineDown(view);
  view.dispatch({ selection: { anchor: doc.length } });
  moveLineUp(view);
  expect(text()).toBe(doc);
});

it("画像をまたいで見出し・引用・太字にしても、画像の行には付けない", () => {
  open(`一\n\n${F}\n\n二`);
  for (const [kind, a, b] of [["heading", "## 一", "## 二"], ["quote", "> 一", "> 二"], ["bold", "**一**", "**二**"]] as const) {
    const s = EditorState.create({ doc: text(), selection: { anchor: 0, head: text().length } });
    const out = s.update(formatChange(s, kind)).state.doc.toString();
    expect(out).toContain(F);
    expect(out.startsWith(a) && out.endsWith(b)).toBe(true);
  }
});

it("送っている間に、入る場所の空行へカーソルを移していたら、画像の下へ移す。手元の絵は片付ける", async () => {
  open("一\n\n二", 1);
  let finish!: (r: ImageResult) => void;
  let done = 0;
  addImages(view, [{ name: "a", preview: null, run: () => new Promise((r) => (finish = r)), done: () => done++ }]);
  view.dispatch({ selection: { anchor: 2 } });
  finish({ ok: true, url: U });
  await new Promise((r) => setTimeout(r));
  expect(text()).toBe(`一\n\n![](${U})\n\n二`);
  expect(head()).toBeGreaterThan(text().indexOf(U));
  expect(done).toBe(1);
});
