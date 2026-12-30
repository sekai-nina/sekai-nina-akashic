// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetAll, markReturn } from "@/lib/scroll-memory";
import { GalleryGrid } from "./gallery-grid";

vi.mock("./actions", () => ({}));
vi.mock("./gallery-viewer", () => ({ GalleryViewer: () => null }));
vi.mock("./gallery-slideshow", () => ({ GallerySlideshow: () => null }));

const item = (id: string) => ({ id, assetId: id, kind: "image", title: id, thumbnailUrl: null, canonicalDate: "2026-11-15T00:00:00.000Z", createdAt: "2026-11-15T00:00:00.000Z", sources: [], entities: [] });
let host: HTMLDivElement;
let root: Root;
let reachEnd: () => void;
let calls: { url: string; answer: (ids: string[], next: string | null) => Promise<void>; fail: () => Promise<void> }[];

const mount = () => act(async () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const props = { initialItems: [item("a1")], initialCursor: "c1", filterOptions: {} } as unknown as Parameters<typeof GalleryGrid>[0];
  root.render(<GalleryGrid {...props} />);
});
const unmount = async () => {
  await act(async () => root.unmount());
  host.remove();
};
const ids = () => [...host.querySelectorAll("[data-gallery-tile]")].map((e) => e.getAttribute("data-scroll-key"));
const press = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!.click());

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  history.replaceState(null, "", "/gallery");
  forgetAll();
  calls = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(cb: (e: { isIntersecting: boolean }[]) => void) { reachEnd = () => cb([{ isIntersecting: true }]); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("fetch", (url: string) => new Promise((resolve, reject) => {
    calls.push({ url, answer: (list, next) => act(async () => resolve({ json: async () => ({ items: list.map(item), nextCursor: next }) })), fail: () => act(async () => reject(new Error("offline"))) });
  }));
  await mount();
});
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

it("続きを読む間に絞り込みを往復しても、同じ続きを 2 回足さない", async () => {
  await act(async () => reachEnd());
  await press("画像");
  await press("すべて");
  await act(async () => reachEnd());
  expect(calls).toHaveLength(3); // 続き・画像・続き (やり直し)
  await calls[0].answer(["a2"], null);
  expect(ids()).toEqual(["a1"]);
  await calls[1].answer(["b1"], null);
  expect(ids()).toEqual(["a1"]);
  await calls[2].answer(["a2"], null);
  expect(ids()).toEqual(["a1", "a2"]);
});

it("戻ったときは、絞り込みと読んだ続きをそのまま使い、読み直さない", async () => {
  await press("画像");
  await calls[0].answer(["b1"], "c2");
  await act(async () => reachEnd());
  await calls[1].answer(["b2"], null);
  expect(ids()).toEqual(["b1", "b2"]);
  await unmount();
  markReturn("/gallery");
  await mount();
  expect(ids()).toEqual(["b1", "b2"]);
  expect(calls).toHaveLength(2);
});

it("開き直したときは、最初の一覧から始める", async () => {
  await press("画像");
  await calls[0].answer(["b1"], null);
  await unmount();
  await mount();
  expect(ids()).toEqual(["a1"]);
  expect(calls).toHaveLength(1);
});

it("絞り込みの読み込みに失敗しても、下まで送ると初めから読み直す", async () => {
  await press("画像");
  await act(async () => reachEnd());
  expect(calls).toHaveLength(1); // 読み込み中は重ねない
  await calls[0].fail();
  await act(async () => reachEnd());
  expect(calls).toHaveLength(2);
  expect(calls[1].url).not.toContain("cursor=");
  await calls[1].answer(["b1"], null);
  expect(ids()).toEqual(["b1"]);
});
