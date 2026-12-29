// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("./upload-image", () => ({ uploadImage: async () => ({ ok: true, key: "k1" }) }));

import { SketchStep, type SketchFrames, type SketchStepActions } from "./sketch-step";

const FRAMES: SketchFrames = {
  href: "/lives/l/frames", outfits: 1, total: 2,
  refs: ["f1", "f2"].map((id) => ({ id, title: `衣装 1 ${id}`, url: `/${id}.svg`, thumbUrl: null })),
};
const SOURCES = [{ id: "a1", title: "写真 1", thumbnailUrl: "/a1.svg" }] as Parameters<typeof SketchStep>[0]["sources"];

let host: HTMLDivElement;
let root: Root;
const removeFrame = vi.fn<NonNullable<SketchStepActions["removeFrame"]>>();
const draw = (frames: SketchFrames | null) =>
  act(async () =>
    root.render(
      <SketchStep
        owner={{ kind: "live", id: "l" }}
        actions={{ saveExtraPrompt: vi.fn(), generate: vi.fn(), saveCrops: vi.fn(), select: vi.fn(), removeFrame }}
        sources={SOURCES} candidates={[]} selectedKey={null} extraPrompt="" crops={{}} refs={[]} frames={frames}
        styleReference={{ url: null, isDefault: true, canEdit: false }}
      />
    )
  );
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const count = () => [...host.querySelectorAll('[role="status"]')].find((e) => e.textContent!.startsWith("選択中"))?.textContent;
const click = (label: string) => act(async () => button(label)!.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  removeFrame.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("写真を押すとすぐ選択中になり、枚数と aria-pressed が変わる。チェックは選択中にだけ出る", async () => {
  await draw(null);
  const photo = () => button("写真 1 を参照にする")!;
  expect([photo().getAttribute("aria-pressed"), photo().querySelector("svg"), count()]).toEqual(["false", null, "選択中 0 / 最大 15 枚"]);
  await click("写真 1 を参照にする");
  expect([photo().getAttribute("aria-pressed"), count()]).toEqual(["true", "選択中 1 / 最大 15 枚"]);
  expect(photo().querySelector("svg")).not.toBeNull();
});

it("コマの × は保存を待たずに外れ、失敗したら選択中に戻して知らせる", async () => {
  let finish!: (r: { ok: false; error: string }) => void;
  removeFrame.mockReturnValue(new Promise((r) => (finish = r)));
  await draw(FRAMES);
  expect(count()).toBe("選択中 2 / 最大 15 枚");
  await click("衣装 1 f1 を参照から外す");
  expect(button("衣装 1 f1 を参照にする")).toBeNull();
  expect(count()).toBe("選択中 1 / 最大 15 枚");
  await act(async () => finish({ ok: false, error: "だめでした" }));
  expect(button("衣装 1 f1 を参照にする")!.getAttribute("aria-pressed")).toBe("true");
  expect(count()).toBe("選択中 2 / 最大 15 枚");
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("だめでした");
});

it("外したコマを選ぶ画面で入れ直すと、また選択中で出る", async () => {
  removeFrame.mockResolvedValue({ ok: true });
  await draw(FRAMES);
  await click("衣装 1 f1 を参照から外す");
  await draw({ ...FRAMES, refs: FRAMES.refs.slice(1) });
  await draw(FRAMES);
  expect(button("衣装 1 f1 を参照にする")!.getAttribute("aria-pressed")).toBe("true");
});

it("衣装に最初の絵を入れても、完了の知らせが消えない", async () => {
  const drawOutfit = (keys: string[]) =>
    act(async () =>
      root.render(
        <SketchStep
          owner={{ kind: "live", id: "l" }} outfitId="o1"
          actions={{ saveExtraPrompt: vi.fn(), generate: vi.fn(), saveCrops: vi.fn(), select: vi.fn(), removeFrame }}
          sources={SOURCES} candidates={keys.map((key) => ({ key, url: `/${key}` }))} selectedKey={keys[0] ?? null}
          extraPrompt="" crops={{}} refs={[]} styleReference={{ url: null, isDefault: true, canEdit: false }}
        />
      )
    );
  await drawOutfit([]);
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "a.png", { type: "image/png" })] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await drawOutfit(["k1"]);
  expect(host.textContent).toContain("この絵に確定しました");
  expect(host.querySelector("details")!.open).toBe(true);
});
