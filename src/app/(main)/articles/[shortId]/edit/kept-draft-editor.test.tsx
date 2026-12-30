// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { articleDraftKey } from "@/lib/articles/edit-draft";
import { putDraft, readDrafts } from "@/lib/kept-draft";
import { confirmLeave } from "@/lib/leave-guard";

/** 企画の無い記事の編集画面の書きかけ (控え・確認・「戻す」) */
const mocks = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/app/(main)/articles/[shortId]/edit/image-actions", () => ({}));
vi.mock("./actions", () => ({ previewArticleAction: vi.fn(), updateArticleAction: mocks.update, suggestHitokotoAction: vi.fn() }));
vi.mock("@/app/(main)/dossiers/[id]/article/actions", () => ({ saveMergeAction: vi.fn(), setTemplateAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));

import { ArticleEditor } from "./article-editor";

const key = articleDraftKey("kiji");
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  localStorage.clear();
  mocks.update.mockReset();
  open();
});
const open = () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
};
const close = async () => {
  await act(async () => root.unmount());
  host.remove();
};
afterEach(async () => {
  await close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const show = (over: { updatedAt?: string; title?: string; body?: string; shortId?: string } = {}) =>
  act(async () => {
    const initial = { title: over.title ?? "題", type: "item", tags: [], date: "", dateMode: "", dateDisplay: "", publishedAt: "", articleUpdatedAt: "", body: over.body ?? "本文\n", draft: false, unlisted: false, ongoing: false };
    root.render(
      <ArticleEditor
        shortId={over.shortId ?? "kiji"} updatedAt={over.updatedAt ?? "v1"} initial={initial} tagOptions={[]} extraKeys={[]} sources={[]} initialPlaces={[]} placeOptions={[]}
        linkCandidates={[]} initialRelated={[]} backlinks={[]} needsReview={false} initialHitokoto={{ hitokoto: null, hitokotoBodyHash: null }}
      />,
    );
  });
const title = () => host.querySelector<HTMLInputElement>("#title")!;
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title(), value);
    title().dispatchEvent(new Event("input", { bubbles: true }));
  });
const wait = () => act(async () => void vi.advanceTimersByTime(600));
const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click());
const submit = () => act(async () => host.querySelector("form")!.requestSubmit());
const asks = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
const patches = () => readDrafts<object>(key).map((d) => d.patch);

describe("企画の無い記事の書きかけ", () => {
  it("控えてから「控えています」と出す。変えていない・元に戻したら、控えも確認も無い", async () => {
    await show();
    expect([asks(), host.textContent!.includes("未保存")]).toEqual([false, false]);
    await type("新しい題");
    expect(host.textContent).not.toContain("控えています");
    await wait();
    expect(host.textContent).toContain("この端末に控えています");
    expect([asks(), patches()]).toEqual([true, [{ values: { title: "新しい題" } }]]);
    await type("題");
    expect([asks(), patches()]).toEqual([false, []]);
  });

  it("打ってすぐ離れても控え、開き直すと戻せる。ほかの記事には出ない", async () => {
    await show();
    await type("書きかけ");
    await close();
    expect(patches()).toHaveLength(1);
    open();
    await show({ shortId: "betsu" });
    expect(host.textContent).not.toContain("残っています");
    await close();
    open();
    await show();
    expect(title().value).toBe("題");
    expect(host.textContent).not.toContain("別の保存");
    await press("戻す");
    expect(title().value).toBe("書きかけ");
    expect(host.textContent).not.toContain("残っています");
  });

  it("pagehide で待たずに控える (iPhone は確認が出ない)", async () => {
    await show();
    await type("書きかけ");
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    expect(patches()).toHaveLength(1);
  });

  it("別の保存が先に入っていたら選ばせる。触っていない欄は新しい保存のまま", async () => {
    putDraft(key, { id: "x", at: 1, base: "v1", patch: { values: { body: "この端末の本文" } } });
    await show({ updatedAt: "v2", title: "別の端末で直した題", body: "別の端末の本文" });
    expect(host.textContent).toContain("そのあとに別の保存が入っています");
    expect(host.querySelector("pre")!.textContent).toBe("この端末の本文");
    expect(host.querySelector<HTMLInputElement>("input[name=body]")!.value).toBe("別の端末の本文");
    await press("戻す");
    expect(host.querySelector<HTMLInputElement>("input[name=body]")!.value).toBe("この端末の本文");
    expect(title().value).toBe("別の端末で直した題");
  });

  it("「捨てる」で控えを消す", async () => {
    putDraft(key, { id: "x", at: 1, base: "v1", patch: { values: { title: "書きかけ" } } });
    await show();
    await press("捨てる");
    expect([title().value, patches()]).toEqual(["題", []]);
  });

  it("控えを選ばずに書き始めても両方残り、「戻す」で入れ替わる", async () => {
    putDraft(key, { id: "x", at: 1, base: "v1", patch: { values: { title: "前の" } } });
    await show();
    await type("いまの");
    await wait();
    expect(patches()).toHaveLength(2);
    await press("戻す");
    expect(title().value).toBe("前の");
    await press("戻す");
    expect(title().value).toBe("いまの");
    expect(patches()).toHaveLength(2);
  });

  it("画面の裏で新しい版が届いても、開いたときの版で保存する (黙って上書きしない)", async () => {
    await show();
    await type("書きかけ");
    await show({ updatedAt: "v2" });
    expect(host.querySelector<HTMLInputElement>("input[name=updatedAt]")!.value).toBe("v1");
  });

  it("保存できたら控えを消し、確認も出さない", async () => {
    mocks.update.mockResolvedValue({ saved: true, renamedFrom: null });
    await show();
    await type("保存する題");
    await wait();
    await submit();
    expect([patches(), asks()]).toEqual([[], false]);
    await close();
    expect(patches()).toEqual([]);
    open();
  });

  it("保存に失敗・通信が切れたら、入力も控えも残る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.update.mockResolvedValueOnce({ error: "別の保存が先" }).mockRejectedValueOnce(new Error("offline"));
    await show();
    await type("書きかけ");
    await submit();
    expect([title().value, patches().length, asks()]).toEqual(["書きかけ", 1, true]);
    await submit();
    expect(host.textContent).toContain("通信に失敗しました");
    expect([title().value, patches().length, asks()]).toEqual(["書きかけ", 1, true]);
  });

  it("途中まで保存できたら、その版から保存し直せる", async () => {
    mocks.update.mockResolvedValue({ error: "聖地を保存できませんでした", updatedAt: "v2" });
    await show();
    await type("書きかけ");
    await submit();
    expect(host.querySelector<HTMLInputElement>("input[name=updatedAt]")!.value).toBe("v2");
    expect(patches()).toHaveLength(1);
    // 元の中身に戻しても、保存済みの中身とは違うので、控えて保存できる
    await type("題");
    await wait();
    expect(patches()).toEqual([{ values: { title: "題" }, related: [] }]);
    expect([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "保存")!.disabled).toBe(false);
  });

  it("途中まで保存できたあと、入った出典は予約から外れる", async () => {
    putDraft(key, { id: "x", at: 1, base: "v1", patch: { values: { title: "書きかけ" }, reserved: [{ shortId: "aaaaaaa", title: "出典の記事", sourceNo: 1 }, { shortId: "bbbbbbb", title: "まだの記事", sourceNo: 2 }] } });
    mocks.update.mockResolvedValue({ error: "聖地を保存できませんでした", updatedAt: "v2", savedSourceNos: [1] });
    await show();
    await press("戻す");
    await submit();
    await wait();
    expect(patches()).toEqual([{ related: [], reserved: [{ shortId: "bbbbbbb", title: "まだの記事", sourceNo: 2 }] }]);
  });

  it("控えられないときは「控えています」と出さず、画面の中の移動でも確認する", async () => {
    await show();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(confirmLeave()).toBe(true);
    await type("書きかけ");
    await wait();
    expect(host.textContent).toContain("控えられませんでした");
    expect(confirmLeave()).toBe(false);
    const link = [...host.querySelectorAll("a")].find((a) => a.textContent?.includes("キャンセル"))!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect([click.defaultPrevented, ask.mock.calls.length]).toEqual([true, 2]);
  });
});
