// @vitest-environment jsdom
import { act, useMemo, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClipMemo, type Memo } from "./clip-memo";
import { placeMemo } from "./clip-memo-place";

describe("placeMemo", () => {
  const view = { left: 0, right: 400, top: 60, bottom: 800 };
  const size = { width: 200, height: 100 };

  it("色の行のすぐ上に、左をそろえて出す", () => {
    expect(placeMemo({ left: 50, right: 90, top: 300, bottom: 320 }, size, view)).toEqual({ left: 50, top: 194 });
  });
  it("上のメニューに隠れるときは下に出す", () => {
    expect(placeMemo({ left: 50, right: 90, top: 100, bottom: 120 }, size, view)).toEqual({ left: 50, top: 126 });
  });
  it("右の端・左の端で切れない", () => {
    expect(placeMemo({ left: 350, right: 390, top: 300, bottom: 320 }, size, view).left).toBe(192);
    expect(placeMemo({ left: -20, right: 30, top: 300, bottom: 320 }, size, view).left).toBe(8);
  });
  it("上にも下にも入らないときは、広いほうに画面の中で出す", () => {
    const low = { left: 0, right: 400, top: 0, bottom: 200 };
    expect(placeMemo({ left: 50, right: 90, top: 60, bottom: 80 }, { width: 200, height: 150 }, low).top).toBe(42);
    expect(placeMemo({ left: 50, right: 90, top: 130, bottom: 150 }, { width: 200, height: 150 }, low).top).toBe(8);
  });
});

describe("ClipMemo", () => {
  let host: HTMLDivElement;
  let root: Root;

  function Text() {
    const ref = useRef<HTMLDivElement>(null);
    const memos = useMemo(
      () =>
        new Map<string, Memo>([
          ["a", { kind: "clip", note: "一つ目" }],
          ["b", { kind: "clip", note: "二つ目" }],
          ["q", { kind: "quoted", shortId: "kiji", title: "見本の記事", draft: true }],
        ]),
      []
    );
    return (
      <>
        <div ref={ref}>
          <mark id="one" data-memos="a">あ</mark>
          <mark id="two" data-memos="a b">い</mark>
          <mark id="quoted" data-memos="q a" tabIndex={0}>え</mark>
          <mark id="none">う</mark>
        </div>
        <ClipMemo containerRef={ref} memos={memos} />
      </>
    );
  }
  const memo = () => document.querySelector("[role=tooltip]");
  const fire = (id: string, type: string, pointerType: string) =>
    act(() => {
      const e = new MouseEvent(type, { bubbles: true });
      Object.defineProperty(e, "pointerType", { value: pointerType });
      document.getElementById(id)!.dispatchEvent(e);
      vi.advanceTimersByTime(500);
    });

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    Element.prototype.getClientRects = () => [new DOMRect(10, 100, 50, 20)] as unknown as DOMRectList;
    vi.stubGlobal("DOMRect", class { constructor(public left: number, public top: number, public width: number, public height: number) {} get right() { return this.left + this.width; } get bottom() { return this.top + this.height; } });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root.render(<Text />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Element.prototype, "getClientRects");
  });

  it("乗せると出て、離れると消える", () => {
    fire("one", "pointerover", "mouse");
    expect(memo()?.textContent).toBe("一つ目");
    fire("none", "pointerover", "mouse");
    expect(memo()).toBeNull();
  });
  it("重なった所は全部のメモを出す", () => {
    fire("two", "pointerover", "mouse");
    expect([...memo()!.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["一つ目", "二つ目"]);
  });
  it("指は触れると出て、外を触ると閉じる。乗せた扱いにはしない", () => {
    fire("one", "pointerover", "touch");
    expect(memo()).toBeNull();
    fire("one", "pointerdown", "touch");
    fire("one", "click", "");
    expect(memo()?.textContent).toBe("一つ目");
    fire("none", "pointerdown", "touch");
    expect(memo()).toBeNull();
  });
  it("前に触れた所の「少ししたら閉じる」が残っていても、開いたばかりのものは閉じない", () => {
    const now = (id: string, type: string, pointerType: string) =>
      act(() => {
        const e = new MouseEvent(type, { bubbles: true });
        Object.defineProperty(e, "pointerType", { value: pointerType });
        document.getElementById(id)!.dispatchEvent(e);
      });
    now("none", "pointerover", "mouse");
    now("one", "pointerdown", "touch");
    now("one", "click", "");
    act(() => void vi.advanceTimersByTime(500));
    expect(memo()?.textContent).toBe("一つ目");
  });
  it("引用済みの所は記事の題とリンクを出し、重なったクリップのメモも並べる", () => {
    fire("quoted", "pointerover", "mouse");
    const box = document.querySelector("[role=dialog]")!;
    expect([...box.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["記事に引用済み: 見本の記事下書き", "クリップのメモ一つ目"]);
    expect(box.querySelector("a")!.getAttribute("href")).toBe("/articles/kiji");
  });
  it("キーボードは、印の上の Enter で記事のリンクへ移り、Esc で印に戻って閉じる", () => {
    const press = (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    act(() => document.getElementById("quoted")!.focus());
    fire("quoted", "pointerover", "mouse");
    press("Enter");
    expect(document.activeElement?.getAttribute("href")).toBe("/articles/kiji");
    press("Escape");
    expect(document.activeElement?.id).toBe("quoted");
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
  it("描き直しで色が別の要素に替わったら閉じる", () => {
    fire("one", "pointerover", "mouse");
    act(() => root.render(<Text key="new" />));
    expect(memo()).toBeNull();
  });
  it("Esc で閉じる", () => {
    fire("one", "pointerover", "mouse");
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(memo()).toBeNull();
  });
});
