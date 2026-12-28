// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../actions", () => new Proxy({ __esModule: true }, { get: (t, k) => (k in t ? t[k as never] : k === "then" ? undefined : vi.fn()), has: () => true }));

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
