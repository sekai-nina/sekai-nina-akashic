// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./use-material-cards", () => ({ useMaterialCards: () => ({}) }));
vi.mock("@/lib/actions", () => ({ materialTextsAction: vi.fn() })); // DB の設定が無い CI でも動くように、続きを読む処理を切り離す

import type { CandidateGroup } from "@/lib/meetgreet/candidates";
import { MaterialsStep } from "./materials-step";
import { ExcerptStep, type ApplyExcerptsResult } from "./workflow/excerpt-step";

const asset = (id: string, kind: string, more = {}) => ({
  id, kind, title: `題 ${id}`, canonicalDate: null, thumbnailUrl: kind === "image" ? `/${id}.svg` : null,
  textPreview: kind === "text" ? "本文です" : null, suggested: true, inDossier: false, ...more,
});
const GROUPS = [
  { key: "g", kind: "blog", title: "見本のブログ", url: null, matched: true, assets: [asset("t1", "text"), asset("p1", "image"), asset("p2", "image", { inDossier: true })] },
] as unknown as CandidateGroup[];

let host: HTMLDivElement;
let root: Root;
const count = () => [...host.querySelectorAll('[role="status"]')].find((e) => e.textContent!.startsWith("選択中"))?.textContent;
const find = (text: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent)!.trim().startsWith(text))!;
const click = (text: string) => act(async () => find(text).click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("文の行も写真も、押すと選択中になって数が変わる。追加済みは選べない", async () => {
  const onApply = vi.fn().mockResolvedValue({ ok: true, added: 1, skipped: 0 });
  await act(async () => root.render(<MaterialsStep groups={GROUPS} topic="ミーグリ" onApply={onApply} />));
  expect(count()).toBe("選択中 0 件");
  expect(host.querySelectorAll("button[aria-pressed]")).toHaveLength(2);

  await click("題 t1");
  expect([find("題 t1").getAttribute("aria-pressed"), find("題 p1").getAttribute("aria-pressed"), count()]).toEqual(["true", "false", "選択中 1 件"]);
  await click("見本のブログ を全部選ぶ");
  expect([find("題 p1").getAttribute("aria-pressed"), count()]).toEqual(["true", "選択中 2 件"]);
  await click("題 t1");
  await click("企画に反映");
  expect(onApply).toHaveBeenCalledWith(["p1"]);
});

it("反映の通信が落ちたら、選んだものを残して知らせる", async () => {
  await act(async () => root.render(<MaterialsStep groups={GROUPS} topic="ミーグリ" onApply={() => Promise.reject(new Error("切れました"))} />));
  await click("題 p1");
  await click("企画に反映");
  expect(host.textContent).toContain("エラー: 切れました");
  expect(count()).toBe("選択中 1 件");
});

it("抜粋の提案は全部選んだ状態で出て、押すと外れる", async () => {
  const onApply = vi.fn<() => Promise<ApplyExcerptsResult>>().mockResolvedValue({ ok: true, added: 1, skipped: 0 });
  const proposals = [{ start: 0, end: 3, text: "楽しかった", reason: "感想" }, { start: 5, end: 8, text: "また来てね", reason: "" }];
  await act(async () =>
    root.render(<ExcerptStep kind="live" onPropose={async () => ({ ok: true, blogs: [{ assetId: "a", title: "ブログ", url: null, proposals }] }) as never} onApply={onApply} />)
  );
  await click("本人の感想の抜粋を提案");
  expect(count()).toBe("選択中 2 / 2 件");
  await click("楽しかった");
  expect([find("楽しかった").getAttribute("aria-pressed"), count()]).toEqual(["false", "選択中 1 / 2 件"]);
  await click("企画に入れる");
  expect(onApply).toHaveBeenCalledWith([{ assetId: "a", start: 5, end: 8 }]);
});
