// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
vi.mock("../actions", () => ({ setSiteVisibilityAction: save, reviewArticleImagesAction: async () => [] }));

import { StudioContext, type StudioContextValue } from "@/app/(main)/studio/studio-context";
import { SiteVisibility } from "./site-visibility";

/** タグが空のスナップは「公開する」を押せず、その場からタグの欄へ移れる */
describe("サイトに公開する", () => {
  let box: HTMLElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    box = document.body.appendChild(document.createElement("div"));
    root = createRoot(box);
  });
  afterEach(() => {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  });
  type Props = Partial<Parameters<typeof SiteVisibility>[0]>;
  const show = (p: Props, studio: StudioContextValue | null = null) =>
    act(() =>
      root.render(
        <StudioContext.Provider value={studio}>
          <SiteVisibility shortId="abc" draft pushed={false} dirty needsReview={false} untaggedSnap canPush {...p} />
        </StudioContext.Provider>,
      ),
    );
  const button = () => box.querySelector("button")!;

  it("押せず、理由とタグの欄へのリンクが出る", () => {
    show({});
    expect(button().disabled).toBe(true);
    expect(box.textContent).toContain("タグが空のスナップは公開できません。タグを 1 つ付けて保存してください");
    expect(box.querySelector("a")!.getAttribute("href")).toBe("/articles/abc/edit?focus=tags");
  });

  it("作業台では、画面を移らずにタグの欄を開く", () => {
    const focusTags = vi.fn();
    show({}, { apiRef: { current: { focusTags } } } as unknown as StudioContextValue);
    act(() => box.querySelector("a")!.click());
    expect(focusTags).toHaveBeenCalledOnce();
  });

  it("タグがあるとき・公開中のものを隠すときは押せて、何も言わない", () => {
    for (const p of [{ untaggedSnap: false }, { draft: false, pushed: true }]) {
      show(p);
      expect(button().disabled).toBe(false);
      expect(box.textContent).not.toContain("タグ");
    }
  });

  it("著者が空のコラムは、公開の確認で知らせるだけで、押せる", async () => {
    const go = () => [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("push する"))!;
    show({ untaggedSnap: false, noAuthor: true });
    await act(async () => button().click());
    expect(box.textContent).toContain("著者が空です");
    expect(go().disabled).toBe(false);
    act(() => root.render(null));
    // 隠すときは言わない
    show({ untaggedSnap: false, noAuthor: true, draft: false, pushed: true });
    await act(async () => button().click());
    expect(box.textContent).not.toContain("著者");
  });

  it("「サイトに出す」は、公開中の記事の直しだけを送るよう頼む (開いたあとで隠した記事を公開し直さない)", async () => {
    save.mockResolvedValue({ ok: false, error: "今サイトに出ていません" });
    show({ draft: false, pushed: true, untaggedSnap: false, update: true });
    await act(async () => button().click());
    const go = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("push する"))!;
    await act(async () => go.click());
    expect(save).toHaveBeenCalledWith("abc", false, {}, {}, true);
    expect(box.textContent).toContain("今サイトに出ていません");
  });
});
