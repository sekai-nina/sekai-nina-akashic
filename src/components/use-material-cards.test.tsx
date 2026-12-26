// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/actions", () => ({ materialCardsAction: vi.fn() }));

import type { MaterialCard } from "@/lib/material/preview";
import { useMaterialCards } from "./use-material-cards";

const card = (): MaterialCard => ({ preview: { talk: false, texts: [] }, thumbnailUrl: null, fullImageUrl: null });

it("60 件ずつ引き、引いたものは引き直さない。失敗した分は一覧が変わったらもう一度引く", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const load = vi.fn(async (refs: string[]) => Object.fromEntries(refs.map((r) => [r, card()])));
  let shown = 0;
  function Probe({ refs }: { refs: string[] }) {
    shown = Object.keys(useMaterialCards(refs, load)).length;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const ids = Array.from({ length: 70 }, (_, i) => `a${i}`);
  const render = (refs: string[]) => act(async () => root.render(<Probe refs={refs} />));

  load.mockRejectedValueOnce(new Error("落ちた"));
  await render(ids);
  expect(load.mock.calls.map(([r]) => r.length)).toEqual([60, 10]);
  expect(shown).toBe(10);
  await render([...ids, "b", "b"]);
  expect(load.mock.calls.slice(2).map(([r]) => r.length)).toEqual([60, 1]);
  expect(shown).toBe(71);
  await render(ids);
  expect(load).toHaveBeenCalledTimes(4);
  await act(async () => root.unmount());
});
