/**
 * 本文の範囲選択を AssetText.content の添字に直す (アセット詳細の本文・作業台の「抜粋」タブで共通)。
 * ブラウザの Range を受けるので、クライアント部品からだけ使う
 */

import { IMG_PLACEHOLDER_RE, stripImagePlaceholders } from "@/lib/utils";


/**
 * DOM の選択範囲を content の文字添字に直す。
 *
 * 描画は `{{IMG:…}}` を画像に置き換える以外は content をそのまま文字列として出している
 * (`whitespace-pre-wrap`、ハイライトの <mark> もテキストは変えない) ので、
 * 「描画されたテキストの先頭から選択位置までの文字数」= 「content から画像プレースホルダを
 * 除いた文字数」になる。プレースホルダ分を足し戻せば content の添字になる。
 *
 * 前後の空白は落として返す (ハイライトが空白から始まらないように)。
 */
export function locateSelection(
  range: Range,
  contentEl: HTMLElement,
  content: string
): { text: string; start: number; end: number } | null {
  const domStart = domOffsetBefore(contentEl, range.startContainer, range.startOffset);
  const domEnd = domOffsetBefore(contentEl, range.endContainer, range.endOffset) ?? (domStart != null && onlyBlankAfter(contentEl, range) ? (contentEl.textContent ?? "").length : null);
  if (domStart == null || domEnd == null || domEnd <= domStart) return null;

  let start = domToContentOffset(content, domStart, "start");
  let end = domToContentOffset(content, domEnd, "end");
  while (start < end && /\s/.test(content[start])) start++;
  while (end > start && /\s/.test(content[end - 1])) end--;
  if (end <= start) return null;
  // 画像をまたいだ選択にはプレースホルダが入るが、抜粋の文字列には出さない
  // (サーバの保存形と同じ。位置は content の添字のまま)
  const text = stripImagePlaceholders(content.slice(start, end)).trim();
  if (!text) return null;
  return { text, start, end };
}

/** contentEl の描画テキスト先頭から (node, offset) までの文字数。contentEl の外なら null */
function domOffsetBefore(contentEl: HTMLElement, node: Node, offset: number): number | null {
  if (!contentEl.contains(node)) return null;
  const r = document.createRange();
  r.selectNodeContents(contentEl);
  r.setEnd(node, offset);
  return r.toString().length;
}

/** 本文の最後の行を 3 回押すと、選択の終わりが次の段落の頭になる (文字は含まない)。それは本文の終わりまで選んだのと同じ */
function onlyBlankAfter(contentEl: HTMLElement, range: Range): boolean {
  const r = document.createRange();
  r.setStartAfter(contentEl);
  r.setEnd(range.endContainer, range.endOffset);
  return !r.toString().trim();
}

/**
 * 描画テキストの添字 → content の添字 (画像プレースホルダの分を足し戻す)。
 *
 * 画像のちょうど境目 (画像の直前 = 直後が同じ描画位置になる) は、選択の始点なら画像の
 * 後ろ、終点なら画像の手前に倒す。そうしないと抜粋の端に `{{IMG:…}}` が混ざる
 */
function domToContentOffset(content: string, domOffset: number, side: "start" | "end"): number {
  let shift = 0;
  for (const m of content.matchAll(IMG_PLACEHOLDER_RE)) {
    const domPos = m.index! - shift;
    if (side === "start" ? domPos > domOffset : domPos >= domOffset) break;
    shift += m[0].length;
  }
  return Math.min(content.length, domOffset + shift);
}
