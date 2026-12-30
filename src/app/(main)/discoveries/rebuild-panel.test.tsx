// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rebuild = vi.hoisted(() => vi.fn());
const mg = vi.hoisted(() => ({ updateMeetGreetAction: vi.fn(), setMeetGreetPreviewAction: vi.fn(), deleteMeetGreetAction: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
const scroll = vi.fn();
vi.mock("./actions", () => ({ rebuildSiteAction: rebuild }));
vi.mock("../meetgreets/actions", () => mg);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

import { MeetGreetFields } from "../meetgreets/[id]/meetgreet-fields";
import { SiteFields } from "../meetgreets/[id]/site-fields";
import { PlaceSaveForm } from "../places/[id]/place-save-form";
import { SavedRebuildPanel } from "./rebuild-panel";

let host: HTMLDivElement;
let root: Root;
const draw = (node: React.ReactNode) => act(async () => root.render(node));
const buttons = (name: string) => [...host.querySelectorAll("button")].filter((b) => b.textContent!.trim() === name);
const click = (name: string, i = 0) => act(async () => buttons(name)[i].click());
const type = (label: string, value: string) =>
  act(async () => {
    const el = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const SHOW = "サイトに載せるには再ビルド (約 6 分)。何件か直してから最後に 1 回でよい";

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  rebuild.mockResolvedValue({ ok: true });
  mg.updateMeetGreetAction.mockResolvedValue({ ok: true });
  mg.setMeetGreetPreviewAction.mockResolvedValue({ ok: true });
  mg.deleteMeetGreetAction.mockResolvedValue({ ok: true });
  Element.prototype.scrollIntoView = scroll;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("ふだんは小さな説明、保存した直後は目立つ案内。頼むと元の説明に戻る", async () => {
  await draw(<SavedRebuildPanel key="a" saved={null} what="見本の直し" />);
  expect(host.textContent).toContain("見本の直しは、保存しただけではサイトに出ません");
  expect(host.querySelector("[role=status]")).toBeNull();
  expect(scroll).not.toHaveBeenCalled();
  await draw(<SavedRebuildPanel key="b" saved="hide" what="見本の直し" />);
  expect(host.textContent).toContain("サイトから消すには再ビルド");
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(rebuild).not.toHaveBeenCalled();
  await click("サイトを再ビルド");
  expect(rebuild).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("見本の直しは、保存しただけではサイトに出ません");
});

it("限定にした直後 (what なし) は、再ビルドを頼んだあとに「載ります」と出さない", async () => {
  await draw(<SavedRebuildPanel saved="hide" />);
  await click("サイトを再ビルド");
  expect(host.textContent).not.toContain("載ります");
});

describe("ミーグリ", () => {
  const meta = { id: "m", single: "見本", label: "", venue: null, edition: null, pairMember: "", isReal: false };
  const fields = (onSite: "upcoming" | "past" | null, canEdit = true, created = false) => (
    <SiteFields meta={meta} outfit="" sources={[]} upcoming={onSite === "upcoming"} onSite={onSite} created={created} canEdit={canEdit} />
  );

  it("次回以降の回は、ペア・予告コーデを保存すると案内が出る。サイトに出ないシングルだけなら出ない", async () => {
    await draw(fields("upcoming"));
    await click("編集");
    await type("シングル", "見本 2");
    await click("保存");
    expect(host.textContent).not.toContain(SHOW);
    await click("編集");
    await type("ペアレーンの相手", "見本の相手");
    await click("保存");
    expect(host.textContent).toContain(SHOW);
    await click("サイトを再ビルド");
    expect(host.textContent).not.toContain(SHOW);
    await click("編集", 1);
    await click("保存");
    expect(host.textContent).toContain(SHOW);
  });

  it("過ぎた回で案内が出るのは、サイトの記事に添える盤・ペアなどを直したときだけ", async () => {
    await draw(fields("past"));
    await click("編集");
    await type("シングル", "見本 2");
    await click("保存");
    await click("編集", 1);
    await click("保存");
    expect(host.textContent).not.toContain(SHOW);
    await click("編集");
    await type("ペアレーンの相手", "見本の相手");
    await click("保存");
    expect(host.textContent).toContain(SHOW);
  });

  it("消したら一覧へ移る。サイトに出ていた回だけ、消すための案内の印を付ける", async () => {
    vi.stubGlobal("confirm", () => true);
    for (const [onSite, to] of [["upcoming", "/meetgreets?site=hide"], [null, "/meetgreets"]] as const) {
      await draw(<div key={to}>{fields(onSite)}</div>);
      await click("編集");
      await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes("削除"))!.click());
      expect(push).toHaveBeenLastCalledWith(to);
    }
    vi.unstubAllGlobals();
  });

  it("サイトに出ている回か: 限定は出ない。過ぎた回は、公開リポジトリに送った公開中の記事があるときだけ", () => {
    const live = { draft: false, githubSha: "x" };
    const onSite = (classification: string, date: string, article: object | null) =>
      MeetGreetFields({ mg: { classification, date, article } as never, sources: [], role: "admin" }).props.onSite;
    expect(onSite("internal", "2099-01-01", null)).toBe("upcoming");
    expect(onSite("confidential", "2099-01-01", live)).toBeNull();
    expect(onSite("internal", "2020-01-01", live)).toBe("past");
    expect(onSite("confidential", "2020-01-01", live)).toBeNull();
    for (const a of [null, { ...live, draft: true }, { ...live, githubSha: null }]) expect(onSite("internal", "2020-01-01", a)).toBeNull();
  });

  it("サイトに出ていない回と、直せない人には何も出さない", async () => {
    await draw(fields(null, true, true));
    expect(buttons("サイトを再ビルド")).toHaveLength(0);
    await draw(fields("upcoming", false, true));
    expect(buttons("サイトを再ビルド")).toHaveLength(0);
  });
});

describe("聖地", () => {
  const form = (onSite: boolean, waitingPush = false) => (
    <PlaceSaveForm placeId="p1" version="v1" action={vi.fn().mockResolvedValue(undefined)} onSite={onSite} waitingPush={waitingPush}>
      <button type="submit">保存</button>
    </PlaceSaveForm>
  );

  it("サイトに載っている聖地は、保存すると案内が出る。push 待ちの記事があれば push へ案内する", async () => {
    await draw(form(true));
    expect(host.textContent).not.toContain(SHOW);
    await click("保存");
    expect(host.textContent).toContain(SHOW);
    expect(host.querySelector("a[href='/articles/push']")).toBeNull();
    await draw(form(true, true));
    expect(host.querySelector("a[href='/articles/push']")).toBeTruthy();
    // 再ビルドでは載らないので、ボタンも「載っている」も出さない
    expect(buttons("サイトを再ビルド")).toHaveLength(0);
    expect(host.textContent).not.toContain("サイトに載っている");
  });

  it("限定・まだ載っていない聖地には、ボタンも説明も出さない。保存しても、限定に変えても同じ", async () => {
    await draw(form(false));
    await click("保存");
    expect(host.textContent).toBe("保存");
    await draw(form(true));
    await draw(form(false));
    expect(host.textContent).toBe("保存");
  });
});
