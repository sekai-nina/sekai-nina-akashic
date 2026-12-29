import type { Viewing } from "./types";

/** 1 件のページの URL から、何を見ているかを決める。ペーン (開いている画面) と Discord (貼ったリンク) で同じものを使う */
export type Target = Extract<Viewing, { id: string }>;

/** 一覧や別の機能のページで、ID ではない所 */
const NOT_ID = new Set(["new", "push", "tweets", "import", "work"]);

const DETAIL: { path: RegExp; kind: Target["kind"]; label: string }[] = [
  { path: /^\/(?:assets|video-scenes)\/([\w-]+)/, kind: "asset", label: "このアセット" },
  { path: /^\/(?:studio|dossiers)\/([\w-]+)/, kind: "dossier", label: "この企画" },
  { path: /^\/articles\/([\w-]+)/, kind: "article", label: "この記事" },
  { path: /^\/entities\/([\w-]+)/, kind: "entity", label: "この項目" },
  { path: /^\/dictionary\/([\w-]+)/, kind: "word", label: "この言葉" },
  { path: /^\/places\/([\w-]+)/, kind: "place", label: "この聖地" },
  { path: /^\/announcements\/([\w-]+)/, kind: "announcement", label: "このお知らせ" },
  { path: /^\/anniversaries\/([\w-]+)/, kind: "anniversary", label: "この記念日" },
  { path: /^\/meetgreets\/([\w-]+)/, kind: "meetgreet", label: "このミーグリ" },
  { path: /^\/lives\/([\w-]+)/, kind: "live", label: "このライブ" },
  { path: /^\/songs\/([\w-]+)/, kind: "song", label: "この曲" },
  { path: /^\/repo\/([\w-]+)/, kind: "repo", label: "この収集" },
];

export function targetOfPath(pathname: string): { target: Target; label: string } | null {
  for (const d of DETAIL) {
    const id = pathname.match(d.path)?.[1];
    if (id && !NOT_ID.has(id)) return { target: { kind: d.kind, id }, label: d.label };
  }
  return null;
}
