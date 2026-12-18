import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), kind: vi.fn(), workflow: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/domain/dossiers", () => ({ getDossierKind: mocks.kind }));
vi.mock("@/lib/domain/dossier-article-workflow", () => ({ getDossierArticleWorkflow: mocks.workflow }));
vi.mock("@/lib/domain/article-workflow", () => ({ WorkflowInputError: class extends Error {} }));
vi.mock("@/lib/domain/dossier-article", () => ({ suggestTemplate: () => null }));
vi.mock("@/lib/article-workflow/templates", () => ({ selectableTemplates: () => [{ key: "outing" }], getTemplate: () => ({ needsAi: true }) }));
vi.mock("./template-picker", () => ({ TemplatePicker: () => <p>テンプレート選択</p> }));
vi.mock("next/link", () => ({ default: ({ children, href, ...props }: React.ComponentProps<"a">) => <a href={href} {...props}>{children}</a> }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); }, redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
import Page from "./page";
import { WorkflowInputError } from "@/lib/domain/article-workflow";

const props = { params: Promise.resolve({ id: "d1" }), searchParams: Promise.resolve({}) };
const workflow = (patch: Record<string, unknown> = {}) => ({
  dossier: { id: "d1", title: "素材", articles: [], articleTemplate: "outing" },
  template: "outing", preparation: null, editable: false, article: null, articleId: null, needsChoice: false, ...patch,
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ user: { id: "u1", role: "member", clearance: "internal" } });
  mocks.kind.mockResolvedValue("general");
  mocks.workflow.mockResolvedValue(workflow());
});
it("企画を編集できる人は作業台へ転送する (選んだ記事も引き継ぐ)", async () => {
  mocks.workflow.mockResolvedValue(workflow({ editable: true }));
  await expect(Page(props)).rejects.toThrow("redirect:/studio/d1");
  await expect(Page({ ...props, searchParams: Promise.resolve({ article: "a2" }) })).rejects.toThrow("redirect:/studio/d1?article=a2");
});
it("閲覧のみの利用者にはプレビュー・保存を出さず、記事への参照を残す", async () => {
  mocks.workflow.mockResolvedValue(workflow({ article: { id: "a1", shortId: "short1", title: "記事" } }));
  const html = renderToStaticMarkup(await Page(props));
  expect(html).toContain('href="/articles/short1"');
  expect(html).not.toContain('href="/articles/short1/edit"');
  expect(html).toContain('href="/studio/d1/materials"');
});
it("ミーグリ・ライブは準備画面へ戻れる", async () => {
  mocks.workflow.mockResolvedValue(workflow({ template: "meetgreet", preparation: { kind: "meetgreet", href: "/meetgreets/c1", title: "準備情報", period: "2026-10-17", materialCount: 4, keptReports: 3, hasSketch: true } }));
  const html = renderToStaticMarkup(await Page(props));
  expect(html).toContain('href="/meetgreets/c1"');
  expect(html).not.toContain("テンプレート選択");
});
it("見えない器のエラーではテンプレート選択を表示しない", async () => {
  mocks.workflow.mockRejectedValue(new WorkflowInputError("準備情報を閲覧できません"));
  const html = renderToStaticMarkup(await Page(props));
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("テンプレート選択");
});
it("クリップのプールから直接記事を生成しない", async () => {
  mocks.kind.mockResolvedValue("clips");
  await expect(Page(props)).rejects.toThrow("redirect:/clips");
  expect(mocks.workflow).not.toHaveBeenCalled();
});
