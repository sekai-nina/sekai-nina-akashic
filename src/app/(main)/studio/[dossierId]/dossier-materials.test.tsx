// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions", () => ({ materialTextsAction: load }));

import { previewFor, type PreviewText } from "@/lib/material/preview";
import { DossierMaterials } from "./dossier-materials";
import type { StudioInsert, StudioMaterial } from "./materials-pane";

let host: HTMLDivElement;
let root: Root;
const insert = vi.fn();
const onWatch = vi.fn();
const text = (type: PreviewText["type"], t: string, more = false): PreviewText => ({ type, text: t, more });

function item(id: string, over: { kind?: string; title?: string; date?: string; talk?: boolean; texts?: PreviewText[]; excerpt?: string; note?: string; watchable?: boolean } = {}): StudioMaterial {
  const excerpt = over.excerpt ?? "";
  return {
    id: `i-${id}`, kind: "asset_ref", caption: "", note: over.note ?? "", excerpt, excerptType: null, excerptStart: null, excerptEnd: null,
  mediaStartSec: null,
  mediaEndSec: null,
    externalUrl: null, imageUrl: null, fullImageUrl: null, tweets: [], preview: previewFor(over.talk ?? false, over.texts ?? [], excerpt),
    asset: { id, kind: over.kind ?? "text", title: over.title ?? `題 ${id}`, date: over.date ?? null, thumbnailUrl: null, watchable: over.watchable },
  };
}

const render = (items: StudioMaterial[], notes: Parameters<typeof DossierMaterials>[0]["notes"] = []) =>
  act(async () =>
    root.render(
      <DossierMaterials
        dossierId="d" articleId="a" items={items} sources={[]} editable notes={notes} onWatch={onWatch} onSearch={null}
        insert={{ insert, canInsert: true, unsaved: false, pendingKey: null } as unknown as StudioInsert}
      />
    )
  );
const button = (name: string) => [...host.querySelectorAll("button")].filter((b) => b.textContent?.includes(name));
const click = (b: HTMLElement) => act(async () => b.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  load.mockReset();
  insert.mockReset();
  onWatch.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("企画の素材の一覧", () => {
  it("続けて読むトークは人と日付を 1 回だけ出し、文と時刻を並べる", async () => {
    const t = (id: string, at: string, body: string) => item(id, { talk: true, title: `山田トーク ${id}`, date: at, texts: [text("message_body", body)] });
    await render([t("a", "2026-11-10T10:13:00Z", "ひとつ目"), t("b", "2026-11-10T13:13:00Z", "ふたつ目")]);
    expect(host.textContent).toContain("山田のトーク 2026-11-10・2 件");
    expect(host.textContent).toMatch(/19:13ひとつ目.*22:13ふたつ目/);
    expect(host.textContent).not.toContain("山田トーク");
  });

  it("抜粋の無いブログは「抜粋なし」と分かる。抜粋は何個目かを出す", async () => {
    await render([item("x", { texts: [text("body", "書き出し")] }), item("y", { excerpt: "一つ", texts: [text("body", "本文")] }), item("y", { excerpt: "二つ" })].map((i, n) => ({ ...i, id: `i${n}` })));
    expect(host.textContent).toContain("本文の書き出し（抜粋なし）書き出し");
    expect(host.textContent).toContain("抜粋 1/2一つ");
    expect(host.textContent).toContain("抜粋 2/2二つ");
  });

  it("続きは押したときだけ読む。まとめて開いても読みに行かない", async () => {
    load.mockResolvedValue([text("message_body", "頭と続き")]);
    await render([item("a", { talk: true, texts: [text("message_body", "頭", true)] }), item("b")]);
    await click(button("まとめて開く")[0]);
    expect(load).not.toHaveBeenCalled();
    await click(button("続きを読む")[0]);
    expect(load).toHaveBeenCalledExactlyOnceWith("a");
    expect(host.textContent).toContain("頭と続き");
    await click(button("まとめて閉じる")[0]);
    expect(host.textContent).not.toContain("頭と続き");
  });

  it("続きを読めなくても、書き出しは残る", async () => {
    load.mockRejectedValue(new Error("x"));
    await render([item("a", { texts: [text("body", "頭", true)] })]);
    await click(button("続きを読む")[0]);
    expect(host.textContent).toContain("続きを読めませんでした");
    expect(host.textContent).toContain("頭");
  });

  it("動画は場面の時刻と字幕を出し、時刻から見返せる", async () => {
    const note = { id: "n", assetId: "v", sec: 754, note: "メモの文", line: "字幕の行", label: "", sourceLabel: "", sourceUrl: null, url: null, createdBy: null, updatedAt: "" };
    await render([item("v", { kind: "video", watchable: true, texts: [text("caption", "字幕の頭")] })], [{ assetId: "v", title: "", notes: [note] }]);
    expect(host.textContent).toContain("12:34「字幕の行」メモの文");
    expect(host.textContent).not.toContain("字幕の頭");
    await click(button("12:34")[0]);
    expect(onWatch.mock.calls[0][0]).toMatchObject({ assetId: "v", startAt: 754 });
  });

  it("「出典にして挿入」は今までと同じ値を渡す", async () => {
    await render([item("a", { excerpt: "抜粋の文" })]);
    await click(button("出典にして挿入")[0]);
    expect(insert.mock.calls[0][0]).toEqual({ key: "i-a", assetId: "a", label: "題 a", excerpt: "抜粋の文", excerptType: null, excerptStart: null, excerptEnd: null });
  });

  it("抜粋のあるブログは、本文を閉じたあとも開き直せる", async () => {
    load.mockResolvedValue([text("body", "前の文。抜粋。後の文")]);
    await render([item("a", { excerpt: "抜粋。", texts: [text("body", "前の文。抜粋。後の文")] })]);
    await click(button("本文を読む")[0]);
    expect(host.querySelector("mark")?.textContent).toBe("抜粋。");
    await click(button("閉じる")[0]);
    expect(host.textContent).not.toContain("後の文");
    await click(button("本文を読む")[0]);
    expect(host.textContent).toContain("後の文");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("長いトークの後ろのほうの抜粋は、畳んでいても見える", async () => {
    await render([item("a", { talk: true, excerpt: "後ろの抜粋", texts: [text("message_body", `${"あ".repeat(200)}後ろの抜粋`)] })]);
    expect(host.querySelector("blockquote")?.textContent).toContain("後ろの抜粋");
  });
});
