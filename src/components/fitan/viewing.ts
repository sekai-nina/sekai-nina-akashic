import type { Viewing } from "@/lib/fitan/types";

/** 一覧や別の機能のページで、ID ではない所 */
const NOT_ID = new Set(["new", "push", "tweets"]);

const DETAIL: { path: RegExp; kind: "asset" | "dossier" | "article" | "entity"; label: string }[] = [
  { path: /^\/(?:assets|video-scenes)\/([\w-]+)/, kind: "asset", label: "このアセット" },
  { path: /^\/studio\/([\w-]+)/, kind: "dossier", label: "この企画" },
  { path: /^\/articles\/([\w-]+)/, kind: "article", label: "この記事" },
  { path: /^\/entities\/([\w-]+)/, kind: "entity", label: "この項目" },
];

/** いま見ているもの。渡すのは種類と ID だけ (中身はサーバーが権限を見て読み直す)。label が空なら画面の名前だけを渡す */
export function viewingOf(pathname: string, selected: readonly string[]): { viewing: Viewing; label: string } {
  if (selected.length > 0) return { viewing: { kind: "assets", ids: [...selected] }, label: `選んだ素材 ${selected.length} 件` };
  for (const d of DETAIL) {
    const id = pathname.match(d.path)?.[1];
    if (id && !NOT_ID.has(id)) return { viewing: { kind: d.kind, id }, label: d.label };
  }
  return { viewing: { kind: "page", path: pathname }, label: "" };
}
