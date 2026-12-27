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
  relatedIds: [], articleIds: [], firstAt: null, statsAt: null, examples: [], first: null,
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
