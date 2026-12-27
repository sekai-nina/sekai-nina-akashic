import { MAX_BODY_CHARS, MAX_SELECTED } from "@/lib/fitan/limits";
import { selectedLines } from "@/lib/fitan/proposal";
import type { Viewing } from "@/lib/fitan/types";
import type { StudioLink } from "./store";

/** 今日の発見の画面で開いているブログ */
export const DISCOVERY_BLOG = "このブログの発見";

/** 一覧や別の機能のページで、ID ではない所 */
const NOT_ID = new Set(["new", "push", "tweets", "import"]);

const DETAIL: { path: RegExp; kind: "asset" | "dossier" | "article" | "entity" | "word" | "place" | "announcement" | "anniversary" | "meetgreet" | "live" | "song" | "repo"; label: string }[] = [
  { path: /^\/(?:assets|video-scenes)\/([\w-]+)/, kind: "asset", label: "このアセット" },
  { path: /^\/studio\/([\w-]+)/, kind: "dossier", label: "この企画" },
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

/** いま見ているもの。渡すのは種類と ID だけ (中身はサーバーが権限を見て読み直す)。label が空なら画面の名前だけを渡す */
export function viewingOf(pathname: string, selected: readonly string[], studio: StudioLink | null = null, clips: readonly string[] = [], discoveryBlog: string | null = null): { viewing: Viewing; label: string } {
  if (selected.length > 0) return { viewing: { kind: "assets", ids: [...selected] }, label: `選んだ素材 ${selected.length} 件` };
  if (clips.length > 0 && pathname === "/clips") {
    const n = clips.length;
    return n > MAX_SELECTED
      ? { viewing: { kind: "clips", ids: clips.slice(0, MAX_SELECTED), total: n }, label: `選んだクリップ ${n} 件のうち ${MAX_SELECTED} 件` }
      : { viewing: { kind: "clips", ids: [...clips] }, label: `選んだクリップ ${n} 件` };
  }
  // 今日の発見の確認は、URL に出ないブログが開いていることがある
  if (discoveryBlog && pathname === "/discoveries") return { viewing: { kind: "asset", id: discoveryBlog }, label: DISCOVERY_BLOG };
  // 作業台の本文を開いているときだけ、保存前の本文も渡す (送る直前に読み直す)
  if (studio && pathname === `/studio/${studio.dossierId}` && studio.body.length <= MAX_BODY_CHARS) {
    const { dossierId, articleId, body, selection } = studio;
    const lines = selectedLines({ body, selection });
    return {
      viewing: { kind: "studio", dossierId, articleId, body, selection, citations: [], ...withNotes(studio) },
      label: lines ? `本文の ${lines.from === lines.to ? lines.from : `${lines.from}〜${lines.to}`} 行目` : "この企画と本文",
    };
  }
  for (const d of DETAIL) {
    const id = pathname.match(d.path)?.[1];
    if (id && !NOT_ID.has(id)) return { viewing: { kind: d.kind, id }, label: d.label };
  }
  return { viewing: { kind: "page", path: pathname }, label: "" };
}

const withNotes = (s: StudioLink) => (s.notes.length ? { watchNoteIds: s.notes.map((n) => n.id).slice(0, 30) } : {});

/** 送る直前の本文・選んだ所・出典の番号にする (写しは少し遅れるため) */
export function freshStudio(viewing: Viewing | null, studio: StudioLink | null): Viewing | null {
  if (viewing?.kind !== "studio" || !studio) return viewing;
  const adapter = studio.adapter();
  const { from, to } = adapter.getSelection();
  return { ...viewing, ...withNotes(studio), body: adapter.getBody(), selection: viewing.selection && from !== to ? { from, to } : null, citations: adapter.citations() };
}
