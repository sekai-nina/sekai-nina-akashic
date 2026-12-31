// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArticleAuthor } from "@/lib/articles/author";

/** 記事の編集画面の著者。いつ欄を出し、何を送るかを確かめる */
vi.mock("@/app/(main)/articles/[shortId]/edit/image-actions", () => ({}));
vi.mock("./actions", () => ({ previewArticleAction: vi.fn(), updateArticleAction: vi.fn(), suggestHitokotoAction: vi.fn() }));
vi.mock("@/app/(main)/dossiers/[id]/article/actions", () => ({ saveMergeAction: vi.fn(), setTemplateAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));

import { ArticleEditor } from "./article-editor";

const KO: ArticleAuthor = { name: "甲", icon: "/a.webp" };
const OTSU: ArticleAuthor = { name: "乙", icon: null };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const open = (type: string, initialAuthor: ArticleAuthor | null) =>
  act(async () =>
    root.render(
      <ArticleEditor
        shortId="col1" updatedAt="2026-12-31T00:00:00Z" tagOptions={[]} extraKeys={["author", "author_icon", "og_image"]} sources={[]} initialPlaces={[]} placeOptions={[]} linkCandidates={[]} initialRelated={[]} backlinks={[]}
        initial={{ title: "題", type, tags: [], date: "", dateMode: "", dateDisplay: "", publishedAt: "", articleUpdatedAt: "", body: "本文\n", draft: true, unlisted: false, ongoing: false }}
        needsReview={false} initialHitokoto={{ hitokoto: null, hitokotoBodyHash: null }} initialAuthor={initialAuthor} authorOptions={[KO, OTSU]}
      />,
    ),
  );
const field = () => host.querySelector<HTMLSelectElement>("#author");
const nameBox = () => host.querySelector<HTMLInputElement>('[aria-label="新しい著者の名前"]');
const sent = () => new FormData(host.querySelector("form")!).get("author");
const canSave = () => !([...host.querySelectorAll("button")].find((b) => b.type === "submit") as HTMLButtonElement).disabled;
const put = (el: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
const pick = (label: string) => put(field()!, [...field()!.options].find((o) => o.text === label)!.value);

describe("編集画面の著者", () => {
  it("コラム以外では欄を出さず、著者も送らない", async () => {
    await open("item", KO);
    expect([field(), sent()]).toEqual([null, null]);
    expect(host.textContent).toContain("author, author_icon, og_image");
  });

  it("触らなければ送らない", async () => {
    await open("column", KO);
    expect(field()!.value).toBe("甲");
    expect([sent(), canSave()]).toEqual([null, false]);
    expect(host.textContent).toContain("モデル外の frontmatter: og_image");
  });

  it("選ぶ・なしにする・元に戻す", async () => {
    await open("column", KO);
    await pick("乙");
    expect([sent(), canSave()]).toEqual(["乙", true]);
    await pick("なし");
    expect(sent()).toBe("");
    await pick("甲");
    expect([sent(), canSave()]).toEqual([null, false]);
  });

  it("新しい名前を書ける", async () => {
    await open("column", null);
    await pick("新しい名前を書く");
    expect(sent()).toBeNull();
    await put(nameBox()!, "丙");
    expect(sent()).toBe("丙");
    expect(host.textContent).toContain("アイコンなし");
    await put(nameBox()!, "あ".repeat(31));
    expect(host.textContent).toContain("30 字までです");
  });

  it("「新しい名前を書く」を選んだだけでは、いまの著者を消さない", async () => {
    await open("column", KO);
    await pick("新しい名前を書く");
    expect([nameBox()!.value, sent(), canSave()]).toEqual(["", null, false]);
    expect(host.textContent).toContain("名前を書くまで、著者は変わりません");
    await put(nameBox()!, "丙");
    await put(nameBox()!, " ");
    expect(sent()).toBeNull();
  });

  it("一覧に無い、いまの著者も選択肢に出る", async () => {
    await open("column", { name: "丁", icon: "/d.webp" });
    expect(field()!.selectedOptions[0].text).toBe("丁");
    expect(nameBox()).toBeNull();
  });
});
