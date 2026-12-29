// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/(main)/lives/[id]/outfits/actions", () => ({}));
vi.mock("@/app/(main)/lives/[id]/frames/actions", () => ({}));
vi.mock("@/app/(main)/lives/actions", () => ({}));
vi.mock("./outfit-songs", () => ({ OutfitSongs: () => null, outfitLabel: (o: { no: number }) => `衣装 ${o.no}` }));

import { OutfitsPanel, type PanelOutfit } from "./outfits-panel";

const outfit = (no: number): PanelOutfit => ({
  id: `o${no}`, no, name: "", note: "", hidePicture: false, scene: "", sketchKey: null, sketchUrl: null, candidates: [{ key: `k${no}`, url: `/k${no}.png` }],
  extraPrompt: "", songsChecked: false, frames: null, linked: 1, cover: null,
});

it("書きかけの描き直しの指示は、別の衣装に移って戻っても残り、ほかの衣装には出ない", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <OutfitsPanel
        liveId="l" outfits={[outfit(1), outfit(2)]} songs={[]} performances={[]} titles={[]} initialId={null} canStart={false} groupHref={null}
        sources={[{ id: "a1", title: "写真 1", thumbnailUrl: "/a1.svg" }] as Parameters<typeof OutfitsPanel>[0]["sources"]}
        crops={{}} styleReference={{ url: null, isDefault: true, canEdit: false }}
      />
    )
  );
  const shown = <T extends Element>(selector: string) => [...host.querySelectorAll<T>(selector)].filter((e) => !e.closest("[hidden]"));
  const go = (no: number) => act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="衣装 ${no}"]`)!.click());
  const type = (el: HTMLTextAreaElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const texts = () => shown<HTMLTextAreaElement>("textarea").map((t) => t.value);

  await act(async () => shown<HTMLButtonElement>("button").find((b) => b.textContent === "これを直す")!.click());
  const [extra, note] = shown<HTMLTextAreaElement>("textarea");
  await type(extra, "片手を振る");
  await type(note, "袖を大きく");
  await go(2);
  expect(texts()).toEqual([""]);
  await go(1);
  expect(texts()).toEqual(["片手を振る", "袖を大きく"]);

  await act(async () => root.unmount());
  host.remove();
});
