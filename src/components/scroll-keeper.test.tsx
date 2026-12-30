// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onRouterTransitionStart } from "@/instrumentation-client";
import { clearReturn, readSpot, saveSpot } from "@/lib/scroll-memory";
import { ScrollKeeper } from "./scroll-keeper";
import { useReturnState } from "./use-return-state";

vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useSearchParams: () => new URLSearchParams(location.search),
}));

/** 1 件 100px の一覧。jsdom は並べないので、位置は data-y とスクロール量から答える */
const ROWS = Array.from({ length: 30 }, (_, i) => i);
let extra = 0;
let host: HTMLDivElement;
let root: Root;
const main = () => host.querySelector("main")!;

function Filter() {
  const [value, setValue] = useReturnState("/articles", "filter", "all");
  return <button onClick={() => setValue("image")}>{value}</button>;
}
function App() {
  return (
    <StrictMode>
      <ScrollKeeper />
      <main>
        {location.pathname === "/articles" ? (
          <>
            <Filter />
            <div id="frame" style={{ overflowY: "auto" }}><a href="/articles/in" data-y={5000}>枠の中</a></div>
            {ROWS.map((i) => <a key={i} href={`/articles/${i}`} data-y={i * 100 + extra}>{i}</a>)}
          </>
        ) : <a href="/articles" data-page-back="" data-y={0}>← 記事へ</a>}
      </main>
      <nav><a href="/articles" id="menu">記事</a></nav>
    </StrictMode>
  );
}
const show = (url: string, next = false) => act(async () => {
  history.replaceState(null, "", url);
  root.render(<App />);
  if (next) main().scrollTop = 0; // 新しく開いた画面は Next が一番上から出す
});
const click = (sel: string) => act(async () => {
  const a = host.querySelector<HTMLElement>(sel)!;
  a.addEventListener("click", (e) => e.preventDefault(), { once: true });
  a.click();
});
const frames = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));
const goBack = async () => {
  onRouterTransitionStart(`${location.origin}/articles`, "traverse");
  main().scrollTop = 0;
  await show("/articles");
  await frames();
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  extra = 0;
  clearReturn();
  (globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s };
  document.elementFromPoint = () => null;
  performance.getEntriesByType = (() => []) as typeof performance.getEntriesByType;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const y = this.getAttribute("data-y");
    const top = y === null ? 0 : Number(y) - (this.closest("main")?.scrollTop ?? 0);
    return { top, bottom: top + 100, left: 0, right: 390, width: 390, height: 600 } as DOMRect;
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await show("/articles");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("1 件を開いて戻ると、同じ件が同じ高さに見える", async () => {
  main().scrollTop = 1000;
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await goBack();
  expect(main().scrollTop).toBe(1000);
});

it("上に新しい件が増えていても、開いた件に合わせる", async () => {
  main().scrollTop = 1000;
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  extra = 300;
  await goBack();
  expect(main().scrollTop).toBe(1300);
});

it("本文の「← 〇〇へ」でも戻す", async () => {
  main().scrollTop = 1000;
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await click("[data-page-back]");
  await show("/articles", true);
  await frames();
  expect(main().scrollTop).toBe(1000);
});

it("メニューから開き直すと、一番上のままで、絞り込みも初めから", async () => {
  await click("button");
  expect(host.querySelector("button")!.textContent).toBe("image");
  main().scrollTop = 1000;
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await goBack(); // 印が残った状態から
  expect(main().scrollTop).toBe(1000);
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await click("#menu");
  await show("/articles", true);
  await frames();
  expect(main().scrollTop).toBe(0);
  expect(host.querySelector("button")!.textContent).toBe("all");
});

it("戻ったときは、画面の中の絞り込みも残る", async () => {
  await click("button");
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await goBack();
  expect(host.querySelector("button")!.textContent).toBe("image");
});

it("戻ったあとで条件を変えたら、前に見た条件でも動かさない", async () => {
  main().scrollTop = 1000;
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await goBack();
  saveSpot("/articles?type=quote", { top: 700 });
  onRouterTransitionStart("/articles?type=quote", "push");
  await show("/articles?type=quote", true);
  await frames();
  expect(main().scrollTop).toBe(0);
});

it("戻ったあとに人が触ったら、合わせるのをやめる", async () => {
  main().scrollTop = 1000;
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await goBack();
  window.dispatchEvent(new Event("wheel"));
  main().scrollTop = 400;
  await frames();
  expect(main().scrollTop).toBe(400);
});

it("目印が無く、届かない高さなら下まで送らない (続きの読み込みを走らせない)", async () => {
  saveSpot("/articles", { top: 9000, anchor: { key: "href:/articles/gone", index: 0, offset: 0 } });
  await show("/articles/12", true);
  await goBack();
  await act(async () => void (await vi.advanceTimersByTimeAsync(11_000)));
  expect(main().scrollTop).toBe(0);
});

it("拡大表示が覆っている間は、控えを書き換えない", async () => {
  saveSpot("/articles", { top: 1000, anchor: { key: "href:/articles/12", index: 0, offset: 200 } });
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.elementFromPoint = () => dialog;
  main().scrollTop = 1010;
  await act(async () => {
    main().dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(readSpot("/articles")?.top).toBe(1000);
});

it("中で別にスクロールする枠のリンクは目印にしない (下端まで送らない)", async () => {
  Object.defineProperty(host.querySelector("#frame")!, "scrollHeight", { value: 900 });
  document.elementFromPoint = () => host.querySelector('a[href="/articles/12"]');
  main().scrollTop = 1000;
  await click('a[href="/articles/in"]');
  expect(readSpot("/articles")?.anchor?.key).toBe("href:/articles/12");
  await show("/articles/12", true);
  await goBack();
  expect(main().scrollTop).toBe(1000);
});

it("画面が残ったまま条件だけ変わっても、新しい条件の側に絞り込みを控える", async () => {
  await show("/articles?type=quote");
  await click("button");
  await show("/articles");
  await click('a[href="/articles/12"]');
  await show("/articles/12", true);
  await goBack();
  expect(host.querySelector("button")!.textContent).toBe("image");
});
