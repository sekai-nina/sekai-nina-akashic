// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderArticleBody } from "@/lib/articles/render";
import { ArticleHtml } from "./article-html";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  delete window.twttr;
});

const tweets = (...ids: number[]) => renderArticleBody(ids.map((id) => `![](https://x.com/mihon/status/${id})`).join("\n\n"));
const show = (html: string, id?: string) => act(() => root.render(<ArticleHtml html={html} id={id} />));
const scripts = () => [...document.querySelectorAll("script")];
/** X の部品の代わり。blockquote を描いたものに置き換える */
const load = vi.fn((el?: HTMLElement) => el?.querySelectorAll("blockquote.twitter-tweet").forEach((q) => q.replaceWith(Object.assign(document.createElement("i"), { textContent: "描いた" }))));
const arrive = () => {
  window.twttr = { widgets: { load } };
  scripts()[0].dispatchEvent(new Event("load"));
};
beforeEach(() => load.mockClear());

it("投稿が無ければ、X の部品を読まない", async () => {
  show(await renderArticleBody("本文だけ"));
  expect(scripts()).toHaveLength(0);
});

it("届くまではリンク、届いたら描く。足す・消すと描き直し、部品は 1 回しか読まない", async () => {
  show(await tweets(1));
  show(await tweets(1, 2));
  expect([...host.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["X の投稿を見る", "X の投稿を見る"]);
  expect(scripts()).toHaveLength(1);
  arrive();
  expect(load).toHaveBeenCalledTimes(1);
  expect(host.querySelectorAll("i")).toHaveLength(2);
  show(await tweets(2));
  expect(host.querySelectorAll("i")).toHaveLength(1);
  expect(scripts()).toHaveLength(1);
});

it("親が描き直しても、描いたものが消えない", async () => {
  const html = await tweets(1);
  show(html);
  arrive();
  show(html, "x");
  expect(host.querySelector("#x i")).not.toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
});

it("読み込みに失敗したらリンクが残り、開き直すと読み直す", async () => {
  const html = await tweets(1);
  show(html);
  act(() => void scripts()[0].dispatchEvent(new Event("error")));
  expect(host.querySelector("a")?.getAttribute("href")).toBe("https://twitter.com/x/status/1");
  expect(scripts()).toHaveLength(0);
  act(() => root.render(null));
  show(html);
  expect(scripts()).toHaveLength(1);
});
