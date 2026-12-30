// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let m: typeof import("./scroll-memory");
beforeEach(async () => {
  sessionStorage.clear();
  vi.resetModules();
  m = await import("./scroll-memory");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("位置は URL ごとに覚え、条件が違えば別の画面として扱う", () => {
  m.saveSpot("/search?q=a", { top: 100 });
  m.saveSpot("/search?q=b", { top: 200 });
  expect(m.readSpot("/search?q=a")).toEqual({ top: 100 });
  expect(m.readSpot("/search")).toBeNull();
});

it("読み込み直しても位置は残る", async () => {
  m.saveSpot("/articles", { top: 300, anchor: { key: "href:/articles/x", index: 0, offset: 90 } });
  vi.resetModules();
  expect((await import("./scroll-memory")).readSpot("/articles")?.top).toBe(300);
});

it("古い画面から忘れ、50 より多くは持たない", () => {
  for (let i = 0; i < 51; i++) m.saveSpot(`/a/${i}`, { top: i });
  expect(m.readSpot("/a/0")).toBeNull();
  expect(m.readSpot("/a/50")).toEqual({ top: 50 });
});

it("端末に書けなくても、開いている間は覚える", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  m.saveSpot("/articles", { top: 5 });
  expect(m.readSpot("/articles")).toEqual({ top: 5 });
});

it("画面の中の状態は、その画面へ戻ってきたときだけ返す", () => {
  m.keepState("/gallery?x=1", "filter", "image");
  expect(m.returnedState("/gallery", "filter")).toBeUndefined();
  m.markReturn("/assets/1");
  expect(m.returnedState("/gallery", "filter")).toBeUndefined();
  m.markReturn(`${location.origin}/gallery?x=1`);
  expect(m.returnedState("/gallery", "filter")).toBe("image");
  m.clearReturn();
  expect(m.returnedState("/gallery", "filter")).toBeUndefined();
});

it("30 分より前の状態は使わない", () => {
  vi.useFakeTimers();
  m.keepState("/gallery", "items", [1]);
  m.markReturn("/gallery");
  vi.advanceTimersByTime(29 * 60_000);
  expect(m.returnedState("/gallery", "items")).toEqual([1]);
  vi.advanceTimersByTime(2 * 60_000);
  expect(m.returnedState("/gallery", "items")).toBeUndefined();
});

it("条件の違う URL の状態は混ぜない", () => {
  m.keepState("/studio?filter=pending", "filter", "pending");
  m.keepState("/studio", "filter", "draft");
  m.markReturn("/studio?filter=pending");
  expect(m.returnedState("/studio", "filter")).toBe("pending");
});

it("ボタンで別の所へ移ると印は消え、戻っていく先への移動なら残る", () => {
  m.markReturn("/search?q=a");
  m.movedTo("/search?q=a");
  expect(m.returningTo()).toBe("/search?q=a");
  m.movedTo("/search");
  expect(m.returningTo()).toBeNull();
});

it("ログアウトしたら全部忘れ、前の画面が外れるときの控えも断る", () => {
  const before = m.stateOwner();
  m.keepState("/gallery", "items", ["前の人"]);
  m.saveSpot("/gallery", { top: 5 });
  m.forgetAll();
  m.keepState("/gallery", "items", ["前の人"], before);
  m.markReturn("/gallery");
  expect(m.returnedState("/gallery", "items")).toBeUndefined();
  expect(m.readSpot("/gallery")).toBeNull();
  expect(sessionStorage.length).toBe(0);
});
