// @vitest-environment jsdom
import { act, useActionState, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readDrafts } from "@/lib/kept-draft";
import { useFormDraft } from "./use-form-draft";

let host: HTMLDivElement;
let root: Root;
const open = () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
};
const close = async () => {
  await act(async () => root.unmount());
  host.remove();
};
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  localStorage.clear();
  open();
});
afterEach(async () => {
  await close();
  vi.useRealTimers();
});

const action = vi.fn();
function Form({ version, addr = "" }: { version: string; addr?: string }) {
  const draft = useFormDraft("t:1", version);
  const [, formAction] = useActionState((_: unknown, fd: FormData) => draft.save<{ error: string } | null>(() => action(fd)), null);
  const [on, setOn] = useState(false);
  return (
    <form ref={draft.ref} action={formAction}>
      {draft.offer}
      <input type="hidden" name="id" value="1" />
      <textarea name="body" defaultValue="元" />
      <input name="addr" defaultValue={addr} />
      <select name="kind" defaultValue="a"><option value="a">a</option><option value="b">b</option></select>
      <input type="checkbox" name="on" checked={on} onChange={(e) => setOn(e.target.checked)} />
      <button type="submit">保存</button>
    </form>
  );
}
const show = (version = "v1", addr?: string) => act(async () => root.render(<Form version={version} addr={addr} />));
const body = () => host.querySelector("textarea")!;
const write = (v: string) =>
  act(async () => {
    body().value = v;
    body().dispatchEvent(new Event("input", { bubbles: true }));
  });
const wait = () => act(async () => void vi.advanceTimersByTime(600));
const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click());
const drafts = () => readDrafts("akashic:draft:t:1");

it("離れて開き直すと、文・選択・チェックを戻せる", async () => {
  await show();
  await write("書きかけ");
  await act(async () => {
    const s = host.querySelector("select")!;
    s.value = "b";
    s.dispatchEvent(new Event("change", { bubbles: true }));
    host.querySelector<HTMLInputElement>("[type=checkbox]")!.click();
  });
  await close();
  expect(drafts().map((d) => d.patch)).toEqual([{ body: "書きかけ", kind: "b", on: "on" }]);
  open();
  await show("v2");
  expect(body().value).toBe("元");
  expect(host.textContent).toContain("そのあとに別の保存が入っています");
  await press("戻す");
  await wait();
  expect([body().value, host.querySelector("select")!.value, host.querySelector<HTMLInputElement>("[type=checkbox]")!.checked]).toEqual(["書きかけ", "b", true]);
  expect(drafts()).toHaveLength(1);
});

it("保存に失敗しても書いた文が残り、保存できたら控えを消す", async () => {
  action.mockResolvedValueOnce({ error: "だめ" }).mockResolvedValueOnce(null);
  await show();
  await write("書いた文");
  await press("保存");
  expect(drafts()).toHaveLength(1); // 欄が戻るあいだも、控えは消えない
  await wait();
  await wait();
  expect([body().value, drafts().length]).toEqual(["書いた文", 1]);
  await press("保存");
  await wait();
  expect(drafts()).toEqual([]);
});

it("送っているあいだに書き足した分も、失敗・成功のどちらでも残る", async () => {
  let answer: (r: unknown) => void = () => {};
  action.mockImplementation(() => new Promise((r) => (answer = r)));
  await show();
  await write("送った文");
  await press("保存");
  await write("送った文と続き");
  await act(async () => answer({ error: "だめ" }));
  await wait();
  expect(body().value).toBe("送った文と続き");
  await press("保存");
  await write("送った文と続きの続き");
  await act(async () => answer(null));
  await wait();
  await wait();
  expect(body().value).toBe("送った文と続きの続き");
  expect(drafts().map((d) => d.patch)).toEqual([{ body: "送った文と続きの続き" }]);
});

it("送っているあいだに書き足して控えたあと保存できても、書き足した分の控えは残る", async () => {
  let answer: (r: unknown) => void = () => {};
  action.mockImplementation(() => new Promise((r) => (answer = r)));
  await show();
  await write("送った文");
  await press("保存");
  await write("送った文と続き");
  await wait(); // 書き足した分も、いったん控えられる
  await act(async () => answer(null));
  expect(drafts().map((d) => d.patch)).toEqual([{ body: "送った文と続き" }]);
  await wait();
  await wait();
  expect(body().value).toBe("送った文と続き");
  expect(drafts().map((d) => d.patch)).toEqual([{ body: "送った文と続き" }]);
});

it("画面の裏で別の保存が入っても、触っていない欄を書きかけとして控えない", async () => {
  await show();
  await act(async () => host.querySelector<HTMLInputElement>("[type=checkbox]")!.click());
  await show("v2", "ふぃたんが直した住所");
  expect(host.querySelector<HTMLInputElement>("[name=addr]")!.value).toBe("ふぃたんが直した住所");
  await wait();
  expect(drafts().map((d) => d.patch)).toEqual([{ on: "on" }]);
  await act(async () => host.querySelector<HTMLInputElement>("[type=checkbox]")!.click());
  await wait();
  expect(drafts()).toEqual([]);
});
