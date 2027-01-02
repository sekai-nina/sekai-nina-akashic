// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../actions", () => new Proxy({ __esModule: true }, { get: (t, k) => (k in t ? t[k as never] : k === "then" ? undefined : (t[k as never] = vi.fn() as never)), has: () => true }));

const rebuild = vi.hoisted(() => vi.fn());
vi.mock("../../discoveries/actions", () => ({ rebuildSiteAction: rebuild }));

import { removeExampleAction, saveEntryAction } from "../actions";
import { EntryEditor } from "./entry-editor";

type Entry = Parameters<typeof EntryEditor>[0]["entry"];
const ENTRY: Entry = {
  id: "w", shortId: "w1", headword: "まえの語", reading: "まえのご", kind: "phrase", meaning: "まえの意味", patterns: ["まえの語"], published: false,
  relatedIds: [], articleIds: [], readingUnconfirmed: false, partOfSpeech: null, moreSenses: [], supplement: "", aliases: [], symbolName: null, firstAt: null, statsAt: null, examples: [], first: null,
};
const STATS = { total: 0, monthly: {}, occurrences: [], articles: [], bySource: {} } as unknown as Parameters<typeof EntryEditor>[0]["stats"];

let host: HTMLDivElement;
let root: Root;
const draw = (entry: Entry) => act(async () => root.render(<EntryEditor entry={entry} stats={STATS} others={[]} articles={[]} canEdit />));
const headword = () => host.querySelector("input")!;
const meaning = () => host.querySelector("textarea")!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

Element.prototype.scrollIntoView = () => {};

it("ふぃたんが変えた欄は新しい値になり、書きかけの欄は残る", async () => {
  await draw(ENTRY);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(meaning(), "書きかけ");
    meaning().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await draw({ ...ENTRY, headword: "あとの語", patterns: ["まえの語", "あとの語"] });
  expect(headword().value).toBe("あとの語");
  expect(meaning().value).toBe("書きかけ");
});

const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(name));
const type = (el: HTMLTextAreaElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("ふだんは意味の欄 1 つだけ。「語釈を足す」で②が出て、見え方に番号が付く", async () => {
  const example = { id: "x", assetId: "a", text: "見本の文", at: null, sec: null, kind: "blog" as const, manual: false, title: "見本", url: null, senseId: null };
  await draw({ ...ENTRY, examples: [example, { ...example, id: "t", text: "トークの文", kind: "talk" }] });
  expect(host.querySelector("[aria-label='意味']")).toBeTruthy();
  expect(host.querySelector("select[aria-label='付ける語釈']")).toBeNull();
  await act(async () => button("語釈を足す")!.click());
  await type(host.querySelector("[aria-label='②の語釈']")!, "ふたつめ");
  await act(async () => button("見え方を確かめる")!.click());
  const site = host.querySelector("[aria-label='サイトでの見え方']")!.textContent!;
  expect(site).toContain("①まえの意味「見本の文」");
  expect(site).toContain("②ふたつめ");
  expect(site).not.toContain("トークの文");
});

const publishBox = () => [...host.querySelectorAll("label")].find((l) => l.textContent!.startsWith("サイトに出す"))!.querySelector("input")!;

it("サイトに出す語を保存すると再ビルドの案内が出て、自動では頼まず、頼むと消える", async () => {
  rebuild.mockReset().mockResolvedValue({ ok: true });
  const save = vi.mocked(saveEntryAction).mockResolvedValue({ ok: true });
  await draw(ENTRY);
  await act(async () => button("保存")!.click());
  expect(save).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("何語か直してから");

  await act(async () => publishBox().click());
  expect(host.textContent).toContain("保存していない変更は載りません");
  await act(async () => button("保存")!.click());
  await draw({ ...ENTRY, published: true });
  expect(host.textContent).not.toContain("保存していない変更は載りません");
  expect(host.textContent).toContain("サイトに載せるには再ビルド (約 6 分)。何語か直してから最後に 1 回でよい");
  expect(rebuild).not.toHaveBeenCalled();

  rebuild.mockResolvedValueOnce({ ok: false, error: "だめ" });
  await act(async () => button("サイトを再ビルド")!.click());
  expect(host.textContent).toContain("何語か直してから");
  await act(async () => button("サイトを再ビルド")!.click());
  expect(rebuild).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain("何語か直してから");
});

it("出すのをやめて保存したときも案内が出る。保存に失敗したら出ない", async () => {
  const save = vi.mocked(saveEntryAction).mockResolvedValue({ ok: false, error: "だめ" });
  await draw({ ...ENTRY, published: true });
  await act(async () => publishBox().click());
  await act(async () => button("保存")!.click());
  expect(host.textContent).not.toContain("何語か直してから");
  save.mockResolvedValue({ ok: true });
  await act(async () => button("保存")!.click());
  await draw(ENTRY);
  expect(host.textContent).toContain("サイトから消すには再ビルド");
});

it("使用例を外したとき、サイトに出ないトークの文なら案内は出ない", async () => {
  vi.mocked(removeExampleAction).mockResolvedValue({ ok: true });
  const blog = { id: "b", assetId: "a", text: "見本の文", at: null, sec: null, kind: "blog" as const, manual: false, title: "見本", url: null, senseId: null };
  await draw({ ...ENTRY, published: true, examples: [{ ...blog, id: "t", kind: "talk" }, blog] });
  const off = () => [...host.querySelectorAll("button")].filter((b) => b.textContent === "外す");
  await act(async () => off()[0].click());
  expect(host.textContent).not.toContain("何語か直してから");
  await act(async () => off()[1].click());
  expect(host.textContent).toContain("サイトに載せるには再ビルド");
});

it("種類なしの語は「種類なし」が選ばれ、見え方に空の札も null も出ない。種類を選んで戻して保存すると null を渡す", async () => {
  const save = vi.mocked(saveEntryAction).mockClear().mockResolvedValue({ ok: true });
  await draw({ ...ENTRY, kind: null });
  const select = [...host.querySelectorAll("select")].find((x) => x.textContent!.includes("種類なし"))!;
  const pick = (v: string) =>
    act(async () => {
      select.value = v;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const tags = () => [...host.querySelectorAll("[aria-label='サイトでの見え方'] header p:last-child > span")].map((x) => x.textContent);
  expect(select.selectedOptions[0].textContent).toBe("種類なし");
  await act(async () => button("見え方を確かめる")!.click());
  expect(tags()).toEqual(["回数の記録なし"]);
  await pick("coinage");
  expect(tags()).toEqual(["造語", "回数の記録なし"]);
  await pick("");
  await act(async () => button("保存")!.click());
  expect(save.mock.calls[0][1]).toMatchObject({ kind: null });
});
