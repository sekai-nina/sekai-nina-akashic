// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hitokotoFingerprint, type StoredHitokoto } from "@/lib/articles/hitokoto";

/** 記事の編集画面のひとこと。何を送るか・いつ「確認済みにする」を出すかを確かめる */
const mocks = vi.hoisted(() => ({ suggest: vi.fn() }));
vi.mock("@/app/(main)/articles/[shortId]/edit/image-actions", () => ({}));
vi.mock("./actions", () => ({ previewArticleAction: vi.fn(), updateArticleAction: vi.fn(), suggestHitokotoAction: mocks.suggest }));
vi.mock("@/app/(main)/dossiers/[id]/article/actions", () => ({ saveMergeAction: vi.fn(), setTemplateAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));

import { ArticleEditor } from "./article-editor";

const title = "好きなおでんの具";
const body = "- 一番は餅巾着^[1]\n";
const OK: StoredHitokoto = { hitokoto: "一番は餅巾着", hitokotoBodyHash: hitokotoFingerprint(title, body) };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  mocks.suggest.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function open(initialHitokoto: StoredHitokoto, over: { type?: string; needsReview?: boolean } = {}) {
  const initial = { title, type: over.type ?? "attribute", tags: [], date: "", dateMode: "", dateDisplay: "", publishedAt: "", articleUpdatedAt: "", body, draft: false, unlisted: false, ongoing: false };
  await act(async () =>
    root.render(
      <ArticleEditor
        shortId="snap1" updatedAt="2026-12-29T00:00:00Z" initial={initial} tagOptions={[]} extraKeys={[]} sources={[]} initialPlaces={[]} placeOptions={[]} linkCandidates={[]} initialRelated={[]} backlinks={[]}
        needsReview={over.needsReview ?? false} initialHitokoto={initialHitokoto}
      />,
    ),
  );
}
const field = () => host.querySelector<HTMLInputElement>("#hitokoto");
const sent = () => {
  const d = new FormData(host.querySelector("form")!);
  return { field: d.get("hitokotoField"), value: d.get("hitokoto"), byHand: d.get("hitokotoByHand"), reviewed: d.get("reviewed") };
};
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!.click());
const reviewBox = () => [...host.querySelectorAll("label")].find((l) => l.textContent?.trim() === "確認済みにする")?.querySelector("input") ?? null;
const canSave = () => !([...host.querySelectorAll("button")].find((b) => b.type === "submit") as HTMLButtonElement).disabled;

describe("編集画面のひとこと", () => {
  it("スナップにだけ出る", async () => {
    await open(OK, { type: "item" });
    expect([field(), sent().field]).toEqual([null, null]);
  });

  it("まだ書いていないは値を送らず、「なしにする」で空を送る", async () => {
    await open({ hitokoto: null, hitokotoBodyHash: null });
    expect(host.textContent).toContain("まだ書いていません");
    expect(sent()).toEqual({ field: null, value: null, byHand: null, reviewed: null });
    expect(reviewBox()).toBeNull();
    await press("なしにする");
    expect(sent()).toMatchObject({ field: "1", value: "", byHand: "1" });
    expect(host.textContent).toContain("なし（サイトに出しません）");
    expect(canSave()).toBe(true);
  });

  it("手で直したら確認済みのまま保存できる", async () => {
    await open(OK);
    expect(canSave()).toBe(false);
    await type(field()!, "餅巾着と大根");
    expect(sent()).toMatchObject({ value: "餅巾着と大根", byHand: "1" });
    expect([reviewBox(), canSave()]).toEqual([null, true]);
    await type(field()!, "あ".repeat(17));
    expect(host.textContent).toContain("16 字までです");
  });

  it("AI の案のままなら未確認になり、「確認済みにする」を出す。押したときだけ送る", async () => {
    mocks.suggest.mockResolvedValue({ ok: true, hitokoto: "餅巾着が一番", concern: "" });
    await open(OK);
    await press("AI に書き直してもらう");
    expect(mocks.suggest).toHaveBeenCalledWith({ shortId: "snap1" }, { type: "attribute", title, body });
    expect(field()!.value).toBe("餅巾着が一番");
    expect(sent()).toMatchObject({ value: "餅巾着が一番", byHand: null, reviewed: null });
    expect(host.textContent).toContain("未確認（サイトに出ません）");
    await act(async () => reviewBox()!.click());
    expect(sent().reviewed).toBe("1");
  });

  it("前の言葉に付けた「確認済みにする」は、AI の新しい案に引き継がない", async () => {
    mocks.suggest.mockResolvedValue({ ok: true, hitokoto: "餅巾着が一番", concern: "" });
    await open({ hitokoto: "一番は大根", hitokotoBodyHash: null });
    await act(async () => reviewBox()!.click());
    expect(sent().reviewed).toBe("1");
    await press("AI に書き直してもらう");
    expect(sent()).toMatchObject({ value: "餅巾着が一番", byHand: null, reviewed: null });
  });

  it("AI の答えがいまと同じなら、確認済みのまま変えない", async () => {
    mocks.suggest.mockResolvedValue({ ok: true, hitokoto: "一番は餅巾着", concern: "" });
    await open(OK);
    await press("AI に書き直してもらう");
    expect(host.textContent).toContain("いまと同じでした");
    expect([sent().field, canSave()]).toEqual([null, false]);
  });

  it("AI が失敗したら、書いてあるものを残して理由を出す", async () => {
    mocks.suggest.mockResolvedValue({ ok: false, error: "混み合っています" });
    await open(OK);
    await press("AI に書き直してもらう");
    expect([field()!.value, canSave()]).toEqual(["一番は餅巾着", false]);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("混み合っています");
  });

  it("確認したあとで本文が変わっていれば「古いかもしれない」と、「確認済みにする」を出す", async () => {
    await open({ hitokoto: "一番は大根", hitokotoBodyHash: hitokotoFingerprint(title, "- 一番は大根") });
    expect(host.textContent).toContain("古いかもしれない");
    expect(canSave()).toBe(false);
    await act(async () => reviewBox()!.click());
    expect([sent().reviewed, canSave()]).toEqual(["1", true]);
  });

  it("AI 書きたての記事では、手で書いても確認済みにするまで未確認", async () => {
    await open({ hitokoto: "一番は餅巾着", hitokotoBodyHash: null }, { needsReview: true });
    await type(field()!, "餅巾着");
    expect(host.textContent).toContain("未確認（サイトに出ません）");
    expect(host.textContent).toContain("AI 書きたて（未確認）の記事です");
  });
});
