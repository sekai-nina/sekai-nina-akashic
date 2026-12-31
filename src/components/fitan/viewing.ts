import { MAX_BODY_CHARS, MAX_SELECTED } from "@/lib/fitan/limits";
import { targetOfPath } from "@/lib/fitan/paths";
import { selectedLines } from "@/lib/fitan/proposal";
import type { Viewing } from "@/lib/fitan/types";
import type { StudioLink } from "./store";

/** 見返す画面で読んでいるブログ。前後に動いても path が替わらない (docs/look-back-design.md) */
export const READING_PATH = "/look-back/blog/read";
/** 今日の発見の画面で開いているブログ */
export const DISCOVERY_BLOG = "このブログの発見";

/** いま見ているもの。渡すのは種類と ID だけ (中身はサーバーが権限を見て読み直す)。label が空なら画面の名前だけを渡す */
export function viewingOf(pathname: string, selected: readonly string[], studio: StudioLink | null = null, clips: readonly string[] = [], openBlog: string | null = null): { viewing: Viewing; label: string } {
  if (selected.length > 0) return { viewing: { kind: "assets", ids: [...selected] }, label: `選んだ素材 ${selected.length} 件` };
  if (clips.length > 0 && pathname === "/clips") {
    const n = clips.length;
    return n > MAX_SELECTED
      ? { viewing: { kind: "clips", ids: clips.slice(0, MAX_SELECTED), total: n }, label: `選んだクリップ ${n} 件のうち ${MAX_SELECTED} 件` }
      : { viewing: { kind: "clips", ids: [...clips] }, label: `選んだクリップ ${n} 件` };
  }
  // 今日の発見の確認は、URL に出ないブログが開いていることがある
  if (openBlog && pathname === "/discoveries") return { viewing: { kind: "asset", id: openBlog }, label: DISCOVERY_BLOG };
  if (openBlog && pathname === READING_PATH) return { viewing: { kind: "asset", id: openBlog }, label: "このブログ" };
  // 作業台の本文を開いているときだけ、保存前の本文も渡す (送る直前に読み直す)
  if (studio && pathname === `/studio/${studio.dossierId}` && studio.body.length <= MAX_BODY_CHARS) {
    const { dossierId, articleId, body, selection } = studio;
    const lines = selectedLines({ body, selection });
    return {
      viewing: { kind: "studio", dossierId, articleId, body, selection, citations: [], ...withNotes(studio) },
      label: lines ? `本文の ${lines.from === lines.to ? lines.from : `${lines.from}〜${lines.to}`} 行目` : "この企画と本文",
    };
  }
  const one = targetOfPath(pathname);
  if (one) return { viewing: one.target, label: one.label };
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
