// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CopySourceRef } from "./copy-source-ref";

it("朝 9 時前のものも、日本時間の日付で写す", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  // 日本時間の 6/15 8:48 と、日付だけのもの (UTC 0 時)
  for (const [at, want] of [["2026-06-14T23:48:37.000Z", "2026-06-15"], ["2026-06-15T00:00:00.000Z", "2026-06-15"]]) {
    act(() => root.render(<CopySourceRef assetId="a" title="見本" canonicalDate={at} />));
    await act(async () => box.querySelector("button")!.click());
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`date: ${want}`));
  }
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
