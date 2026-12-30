"use client";

import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Compartment, EditorState, RangeSet, StateEffect, StateField, Transaction, type TransactionSpec } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  keymap,
  placeholder as placeholderExt,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, undo } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  autocompletion,
  completionKeymap,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { tags } from "@lezer/highlight";
import {
  findWikiLinkQuery,
  rankWikiLinkCandidates,
  wikiLinkInsertion,
  type WikiLinkCandidate,
} from "@/lib/articles/wiki-link-complete";
import { ARTICLE_FLAG_LABELS, ARTICLE_TYPE_LABELS, cn } from "@/lib/utils";
import { useLeaveConfirm } from "@/components/kept-draft/use-kept-draft";
import { addImages, firstCursor, imageCards, imageLines, lostImage, sendingImages, type ImageJob } from "./image-cards";
import { imageFilesOf, imageJobOf } from "./image-upload";
import { footnoteNoAt, footnoteSafeInsertPos } from "@/lib/articles/footnotes";

/** 親から本文を操作する口 (記事パネルの「挿入」など) */
export interface MarkdownEditorHandle {
  /** カーソル位置 (選択中なら選択範囲) に文字列を入れ、エディタにフォーカスを戻す */
  insertAtCursor: (text: string) => void;
  /** 本文の pos (先頭からの文字数) に入れ、入れた末尾にカーソルを置いて見せる (作業台の章への差し込み) */
  insertAt: (pos: number, text: string, cursor?: number) => void;
  /** エディタにある本文 (親に渡る前の、いちばん新しいもの) */
  getBody: () => string | null;
  /** 今の選択範囲 (空なら from === to)。エディタから外れても最後の選択が残る */
  getSelection: () => { from: number; to: number; text: string };
  /** from〜to を text に置き換え、置き換えた範囲を選んで見せる (作業台の「AI に頼む」) */
  replaceRange: (from: number, to: number, text: string, opts?: { quiet?: boolean }) => void;
  /** 選んでいる所 (無ければカーソルの行) を、見出し・引用・太字にする。もうなっていれば外す */
  format: (kind: FormatKind) => void;
  focus: () => void;
  /** カーソルの所に、画像を順に入れる。上げている間は、そこに途中の様子を出す */
  addImages: (jobs: ImageJob[]) => void;
  /** 行に印と短い名前を出す (ふぃたんの案の場所)。前の印は消す */
  setMarks: (marks: EditorMark[]) => void;
}

export type FormatKind = "heading" | "quote" | "bold";

export interface EditorMark {
  from: number;
  to: number;
  label: string;
  /** replace: from〜to の行を囲む / insert: from の行の下に線を引く */
  kind: "replace" | "insert";
}

/**
 * 記事本文の Markdown エディタ (#318)。CodeMirror 6。
 *
 * - 値は Markdown の文字列のまま。送信は親の hidden input が持つ (ここは name を持たない)
 * - 色付けは見出し・強調・リンクに加えて、記事独自の `[[記事]]` と脚注 `^[n]`
 * - `[[` を打つと記事タイトルを補完する。記号を隠す Live Preview 風の表示は、画像 (`image-cards.ts`) だけ
 * - 画像の貼り付けとドラッグも受ける
 */
export function MarkdownEditor({
  value,
  onChange,
  disabled,
  candidates,
  knownSourceNos,
  className,
  ref,
  onCursorFootnote,
  footer,
  beforeFirstH2,
  placeholder = "本文 (Markdown)。[[ で記事へのリンク",
  onSendingImages,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  candidates: WikiLinkCandidate[];
  /** 出典がある脚注番号 (保存前の予約も含む)。無い番号の ^[n] は赤で出す */
  knownSourceNos: number[];
  className?: string;
  ref?: Ref<MarkdownEditorHandle>;
  /** カーソルが乗っている ^[n] の番号 (無ければ null)。変わったときだけ呼ぶ (作業台のハイライト) */
  onCursorFootnote?: (no: number | null) => void;
  /**
   * 本文の下、箱の中に出すもの (記事の形の案内)。編集できる領域の外なので、本文には決して混ざらない。
   * あるときは本文の高さを中身に合わせて縮め、すぐ下に続ける
   */
  footer?: ReactNode;
  /**
   * 最初の `## ` の行の手前に挟んで見せるもの (ライブのセットリスト。サイトが同じ所に入れる)。
   * 本文の文字ではないので、保存にもコピーにも入らない。最初の描画のときに渡っていたかで決まる
   */
  beforeFirstH2?: ReactNode;
  /** 本文が空のときの薄い字 (最初の描画のものを使う) */
  placeholder?: string;
  /** 上げている途中の画像の数が変わった。0 になるまで保存させない (本文にまだ入っていない) */
  onSendingImages?: (count: number) => void;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  // 拡張は 1 回しか作らないので、最新の値は ref 越しに読む
  const onChangeRef = useRef(onChange);
  const onCursorFootnoteRef = useRef(onCursorFootnote);
  const onSendingRef = useRef(onSendingImages);
  /** 画像を消した直後か (次に本文を触るまで「元に戻す」を出す) */
  const [removed, setRemoved] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(0);
  // 上げている途中の画像は、本文にも控えにもまだ無い
  useLeaveConfirm(sending ? "画像を送っている途中です。離れると、その画像は入りません。離れますか？" : null);
  useEffect(() => {
    if (!sending) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [sending]);
  const lastFootnote = useRef<number | null>(null);
  const candidatesRef = useRef(candidates);
  /** 直近に onChange で親へ渡した値。親から戻ってきた古い値で上書きしないために持つ */
  const lastSent = useRef(value);
  /** 一度でもカーソルを置いたか (挿入先の判断に使う) */
  const touched = useRef(false);
  const knownRef = useRef<ReadonlySet<number>>(new Set(knownSourceNos));
  const knownKey = [...knownSourceNos].sort((a, b) => a - b).join(",");
  useEffect(() => {
    knownRef.current = new Set(knownKey ? knownKey.split(",").map(Number) : []);
    viewRef.current?.dispatch({ effects: refreshMarks.of(null) });
  }, [knownKey]);
  useEffect(() => {
    onChangeRef.current = onChange;
    onCursorFootnoteRef.current = onCursorFootnote;
    onSendingRef.current = onSendingImages;
    candidatesRef.current = candidates;
  });

  useEffect(() => {
    if (!hostRef.current) return;
    const inserted = beforeFirstH2 ? document.createElement("div") : null;
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        selection: { anchor: firstCursor(value) },
        extensions: [
          imageCards,
          EditorView.domEventHandlers({
            paste(e, view) {
              // 文も入っているもの (表計算ソフトからの写しなど) は、文を貼る
              const files = e.clipboardData?.getData("text/plain") ? [] : imageFilesOf(e.clipboardData);
              if (!files.length || !view.state.facet(EditorView.editable)) return false;
              addImages(view, files.map(imageJobOf));
              return true;
            },
          }),
          history(),
          keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
          // `^…^` の上付き文字・`~…~` の下付き文字は公開サイト (remark) に無い記法。残すと
          // `^[1]^[2]` の間が上付き文字と読まれて脚注の色が付かない
          markdown({ base: markdownLanguage, extensions: [{ remove: ["Superscript", "Subscript"] }] }),
          syntaxHighlighting(highlightStyle),
          articleMarks(() => knownRef.current),
          proposalMarks,
          inserted ? slotBeforeFirstH2(inserted) : [],
          autocompletion({
            override: [(ctx) => wikiLinkSource(ctx, candidatesRef.current)],
            icons: false,
          }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "本文" }),
          placeholderExt(placeholder),
          editable.current.of(EditorView.editable.of(!disabled)),
          EditorView.updateListener.of((u: ViewUpdate) => {
            if (u.focusChanged && u.view.hasFocus) touched.current = true;
            if ((u.selectionSet || u.docChanged) && onCursorFootnoteRef.current) {
              const head = u.state.selection.main.head;
              const line = u.state.doc.lineAt(head);
              const no = footnoteNoAt(line.text, head - line.from);
              if (no !== lastFootnote.current) {
                lastFootnote.current = no;
                onCursorFootnoteRef.current(no);
              }
            }
            const sending = sendingImages(u.state);
            if (sending !== sendingImages(u.startState)) {
              setSending(sending);
              onSendingRef.current?.(sending);
            }
            if (!u.docChanged) return;
            setRemoved(u.transactions.some(lostImage));
            lastSent.current = u.state.doc.toString();
            onChangeRef.current(lastSent.current);
          }),
          theme,
        ],
      }),
    });
    viewRef.current = view;
    setSlot(inserted);
    // 中身が入って高さが変わったら、カーソルの位置を数え直させる
    const resized = inserted && new ResizeObserver(() => view.requestMeasure());
    resized?.observe(inserted!);
    return () => {
      resized?.disconnect();
      view.destroy();
      viewRef.current = null;
    };
    // 初期化は 1 回だけ。以降の value / disabled は下の effect で反映する
  }, []);

  // 外から値が変わったとき (入力由来でない変更) だけ差し替える。
  // 自分が渡した値が遅れて戻ってきただけなら触らない (日本語入力中に 1 文字消えるのを防ぐ)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || value === lastSent.current) return;
    lastSent.current = value;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: Transaction.addToHistory.of(false),
      });
    }
  }, [value]);

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    addImages(jobs: ImageJob[]) {
      const view = viewRef.current;
      // 一度も触っていなければ、末尾に入れる (`insertAtCursor` と同じ)
      if (view) addImages(view, jobs, touched.current ? undefined : view.state.doc.length);
    },
    format(kind: FormatKind) {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch(formatChange(view.state, kind));
      touched.current = true;
      view.focus();
    },
    getBody: () => viewRef.current?.state.doc.toString() ?? null,
    getSelection() {
      const view = viewRef.current;
      if (!view) return { from: 0, to: 0, text: "" };
      const { from, to } = view.state.selection.main;
      return { from, to, text: view.state.sliceDoc(from, to) };
    },
    setMarks(marks: EditorMark[]) {
      const view = viewRef.current;
      if (view && (marks.length || view.state.field(proposalMarks).size)) view.dispatch({ effects: setProposalMarks.of(marks) });
    },
    replaceRange(from: number, to: number, text: string, opts?: { quiet?: boolean }) {
      const view = viewRef.current;
      if (!view) return;
      const len = view.state.doc.length;
      const a = Math.max(0, Math.min(from, len));
      const b = Math.max(a, Math.min(to, len));
      const end = a + text.length;
      view.dispatch({ changes: { from: a, to: b, insert: text }, selection: { anchor: opts?.quiet ? end : a, head: end }, scrollIntoView: true, userEvent: "input" });
      touched.current = true;
      if (!opts?.quiet) requestAnimationFrame(() => view.focus());
    },
    insertAt(pos: number, text: string, cursor?: number) {
      const view = viewRef.current;
      if (!view) return;
      const at = Math.max(0, Math.min(pos, view.state.doc.length));
      view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: cursor ?? at + text.length }, scrollIntoView: true, userEvent: "input" });
      touched.current = true;
      requestAnimationFrame(() => {
        view.focus();
        view.dom.scrollIntoView({ block: "nearest" });
      });
    },
    insertAtCursor(text: string) {
      const view = viewRef.current;
      if (!view) return;
      const sel = view.state.selection.main;
      if (touched.current && !sel.empty) {
        view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input" });
      } else if (touched.current) {
        // カーソルが ^[n] の中なら、割らないようにその後ろに入れる
        const line = view.state.doc.lineAt(sel.head);
        const at = line.from + footnoteSafeInsertPos(line.text, sel.head - line.from);
        view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, scrollIntoView: true, userEvent: "input" });
      } else {
        // 一度も触っていなければカーソルは先頭にある。先頭に入れるより末尾に足す方が自然
        const end = view.state.doc.length;
        view.dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length }, scrollIntoView: true, userEvent: "input" });
      }
      touched.current = true;
      // プレビュー表示中に呼ばれると、まだ隠れていてフォーカスできない。表示に切り替わってから戻す。
      // スマホでは記事パネルが本文の下にあるので、本文まで戻す
      requestAnimationFrame(() => {
        view.focus();
        view.dom.scrollIntoView({ block: "nearest" });
      });
    },
  }));

  useEffect(() => {
    viewRef.current?.dispatch({ effects: editable.current.reconfigure(EditorView.editable.of(!disabled)) });
  }, [disabled]);

  return (
    <div
      data-editor-box
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        // 受けないときも止める。止めないと、落とした画像をブラウザーが開いて、書きかけの画面が消える
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDropCapture={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        const view = viewRef.current;
        const files = imageFilesOf(e.dataTransfer);
        if (!view || disabled || !files.length) return;
        addImages(view, files.map(imageJobOf), dropSpot(view, e.clientY));
      }}
      onMouseDown={(e) => {
        // 案内の下の空いた所を押しても、書き始められるようにする
        const view = viewRef.current;
        if (e.target !== e.currentTarget || !view || disabled) return;
        e.preventDefault();
        view.dispatch({ selection: { anchor: view.state.doc.length } });
        view.focus();
      }}
      className={cn(
        // 高さはエディタの起動前から確保する (後から伸びて下の欄がずれないように)
        "min-h-[60vh] rounded-lg border border-slate-200 bg-white focus-within:border-teal-500",
        footer && "[--editor-min:3rem]",
        disabled && "bg-slate-50",
        dragging && "outline-3 -outline-offset-4 outline-dashed outline-teal-600",
        className,
      )}
    >
      <div ref={hostRef} />
      {slot && createPortal(beforeFirstH2, slot)}
      {footer}
      {removed && !disabled && (
        <div className="pointer-events-none sticky bottom-20 z-10 flex justify-center md:bottom-4">
          <p role="status" className="pointer-events-auto flex items-center gap-2 rounded-full bg-[#2d4a52] py-1 pl-5 pr-2 text-sm text-white shadow-lg">
            画像を消しました
            <button
              type="button"
              className="min-h-11 rounded-full px-3 font-bold underline"
              onClick={() => {
                if (viewRef.current) undo(viewRef.current);
                setRemoved(false);
              }}
            >
              元に戻す
            </button>
          </p>
        </div>
      )}
    </div>
  );
}

/** 落とした高さにいちばん近い、行の切れ目 */
function dropSpot(view: EditorView, y: number): number {
  const at = y - view.documentTop;
  const block = view.lineBlockAtHeight(at);
  return at < block.top + block.height / 2 ? block.from : block.to;
}

function wikiLinkSource(ctx: CompletionContext, candidates: WikiLinkCandidate[]): CompletionResult | null {
  const line = ctx.state.doc.lineAt(ctx.pos);
  const found = findWikiLinkQuery(line.text.slice(0, ctx.pos - line.from));
  if (!found) return null;
  const options: Completion[] = rankWikiLinkCandidates(candidates, found.query).map((c) => ({
    label: c.title,
    detail: [c.type ? ARTICLE_TYPE_LABELS[c.type] : null, c.draft ? ARTICLE_FLAG_LABELS.draft : null, c.unlisted ? ARTICLE_FLAG_LABELS.unlisted : null]
      .filter(Boolean)
      .join(" ・ "),
    apply: (view, _completion, from, to) => {
      const { insert, consumeAfter } = wikiLinkInsertion(c.title, view.state.sliceDoc(to, view.state.doc.lineAt(to).to));
      view.dispatch({
        changes: { from, to: to + consumeAfter, insert },
        selection: { anchor: from + insert.length },
        userEvent: "input.complete",
      });
    },
  }));
  return {
    from: line.from + found.from,
    options,
    // 並べ替えは自前でしているので CodeMirror のあいまい一致は使わない
    filter: false,
  };
}

/** 最初の `## ` の行の手前 (無ければ本文の最後) に、`dom` を挟む */
function slotBeforeFirstH2(dom: HTMLElement) {
  class Slot extends WidgetType {
    toDOM() {
      return dom;
    }
    eq() {
      return true;
    }
    // 中のボタンを押しても、カーソルを動かさない
    ignoreEvent() {
      return true;
    }
  }
  const widget = new Slot();
  const at = ({ doc }: EditorState) => {
    for (let n = 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (line.text.startsWith("## ")) return Decoration.set(Decoration.widget({ widget, block: true, side: -1 }).range(line.from));
    }
    return Decoration.set(Decoration.widget({ widget, block: true, side: 1 }).range(doc.length));
  };
  return StateField.define<DecorationSet>({
    create: at,
    update: (deco, tr) => (tr.docChanged ? at(tr.state) : deco),
    provide: (f) => EditorView.decorations.from(f),
  });
}

/** 見出し・引用は行の頭の記号、太字は選んだ文字を囲む記号。どちらももう一度で外れる */
export function formatChange(state: EditorState, kind: FormatKind): TransactionSpec {
  const { from, to } = state.selection.main;
  if (kind === "bold") {
    const text = state.sliceDoc(from, to);
    const inside = text.length > 4 && text.startsWith("**") && text.endsWith("**");
    const around = state.sliceDoc(from - 2, from) === "**" && state.sliceDoc(to, to + 2) === "**";
    if (inside) return { changes: { from, to, insert: text.slice(2, -2) }, selection: { anchor: from, head: to - 4 }, userEvent: "input" };
    if (around) return { changes: [{ from: from - 2, to: from }, { from: to, to: to + 2 }], selection: { anchor: from - 2, head: to - 2 }, userEvent: "input" };
    if (from === to) return { changes: { from, insert: "****" }, selection: { anchor: from + 2 }, userEvent: "input" };
    // 行ごとに囲む (段落をまたぐ太字は無い)。行の頭の記号と、両端のかぎかっこ・句読点は外に置く:
    // `あ**「い」**う` は、記号の隣がかっこなので、サイトで太字にならない
    const images = imageLines(state);
    const parts: { from: number; to: number }[] = [];
    for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) {
      if (images.has(n)) continue;
      const line = state.doc.line(n);
      const mark = /^(?:\s|>|#{1,6}\s|[-*+]\s|\d+\.\s)*/.exec(line.text)![0].length;
      const a = Math.max(from, line.from + mark);
      const b = Math.min(to, line.to);
      const t = a < b ? state.sliceDoc(a, b) : "";
      if (!t.trim()) continue;
      const head = /^[\s\p{P}\p{S}]*/u.exec(t)![0].length;
      const tail = /[\s\p{P}\p{S}]*$/u.exec(t)![0].length;
      parts.push(head === t.length ? { from: a, to: b } : { from: a + head, to: b - tail });
    }
    if (!parts.length) return {};
    const changes = state.changes(parts.flatMap((p) => [{ from: p.from, insert: "**" }, { from: p.to, insert: "**" }]));
    return { changes, selection: { anchor: changes.mapPos(parts[0].from, 1), head: changes.mapPos(parts[parts.length - 1].to, -1) }, userEvent: "input" };
  }
  const prefix = kind === "heading" ? "## " : "> ";
  // 画像と説明の行には付けない (図が壊れる)
  const images = imageLines(state);
  const lines = [];
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) if (!images.has(n)) lines.push(state.doc.line(n));
  if (!lines.length) return {};
  const on = lines.every((l) => l.text.startsWith(prefix));
  const changes = state.changes(lines.map((l) => (on ? { from: l.from, to: l.from + prefix.length } : { from: l.from, insert: prefix })));
  return { changes, selection: { anchor: changes.mapPos(from, 1), head: changes.mapPos(to, 1) }, userEvent: "input" };
}

/** 出典の番号が変わったとき、脚注の色を塗り直させる */
const refreshMarks = StateEffect.define<null>();

/**
 * `[[記事]]` と脚注 `^[n]` に印を付ける (Markdown の文法には無いので正規表現で)。
 * 脚注は宛先の出典があるか (`knownSourceNos()`) で色を変える
 */
function articleMarks(knownSourceNos: () => ReadonlySet<number>) {
  const decorator = new MatchDecorator({
    regexp: /\[\[[^\[\]\n]+\]\]|\^\[(\d+)(?:@\d{1,2}(?::\d{2}){1,2})?\]/g,
    decoration: (m) =>
      m[0].startsWith("[[") ? wikiLinkMark : knownSourceNos().has(Number(m[1])) ? footnoteMark : danglingFootnoteMark,
  });
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorator.createDeco(view);
      }
      update(u: ViewUpdate) {
        this.decorations = u.transactions.some((t) => t.effects.some((e) => e.is(refreshMarks)))
          ? decorator.createDeco(u.view)
          : decorator.updateDeco(u, this.decorations);
      }
    },
    { decorations: (v) => v.decorations },
  );
}
const wikiLinkMark = Decoration.mark({ class: "cm-wiki-link" });
const footnoteMark = Decoration.mark({ class: "cm-footnote-ref" });
const danglingFootnoteMark = Decoration.mark({
  class: "cm-footnote-ref cm-footnote-dangling",
  attributes: { title: "この番号の出典がありません" },
});

/** ふぃたんの案の場所。文を直している間も、行についていく */
const setProposalMarks = StateEffect.define<EditorMark[]>();
const proposalMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    const set = tr.effects.find((e) => e.is(setProposalMarks));
    if (!set) return marks.map(tr.changes);
    const { doc } = tr.state;
    // 1 行に書き直しと足す案が両方あることがあるので、行ごとにまとめる
    const lines = new Map<number, { kinds: Set<string>; labels: string[] }>();
    for (const m of set.value) {
      const first = doc.lineAt(Math.min(m.from, doc.length)).number;
      const last = m.kind === "insert" ? first : doc.lineAt(Math.min(m.to, doc.length)).number;
      for (let n = first; n <= last; n++) {
        const line = lines.get(n) ?? { kinds: new Set(), labels: [] };
        line.kinds.add(`cm-proposal-${m.kind}`);
        if (n === first) line.labels.push(m.label);
        lines.set(n, line);
      }
    }
    return RangeSet.of(
      [...lines].map(([n, l]) =>
        Decoration.line({ class: `cm-proposal ${[...l.kinds].join(" ")}`, ...(l.labels.length ? { attributes: { "data-proposal": l.labels.join(" ／ ") } } : {}) }).range(doc.line(n).from),
      ),
      true,
    );
  },
  provide: (f) => EditorView.decorations.from(f),
});

const highlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "700", fontSize: "1.25em", color: "var(--text)" },
  { tag: tags.heading2, fontWeight: "700", fontSize: "1.15em", color: "var(--text)" },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: "700", color: "var(--text)" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--brand-teal-ink)" },
  { tag: tags.quote, color: "var(--muted)" },
  { tag: tags.monospace, color: "var(--muted)", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.86em" },
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.meta], color: "var(--muted)" },
]);

const theme = EditorView.theme({
  "&": { fontSize: "1rem", minHeight: "var(--editor-min, 60vh)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "inherit",
    lineHeight: "1.9",
  },
  // 高さは文字の欄に持たせる (外枠に持たせると、空いた所を押しても書き始められない)
  ".cm-content": { padding: "0.75rem 1rem", minHeight: "var(--editor-min, 60vh)" },
  ".cm-line": { padding: "0" },
  ".cm-wiki-link": { color: "var(--brand-teal-ink)", backgroundColor: "var(--color-teal-50)", borderRadius: "2px" },
  // 脚注は常に青。`[n]` は Markdown のリンクとしても色が付くので、内側の span ごと揃える
  ".cm-footnote-ref, .cm-footnote-ref *": { color: "var(--brand-teal-ink) !important" },
  // 宛先の出典が無い ^[n] は赤の波線
  ".cm-footnote-dangling, .cm-footnote-dangling *": {
    color: "#ad4e2f !important",
    textDecoration: "underline wavy #ad4e2f",
  },
  // ふぃたんの案: 書き直す行は左の線と薄い地、足す所は行の下の点線
  ".cm-proposal-replace": { backgroundColor: "var(--color-teal-50)", boxShadow: "inset 3px 0 0 #5a9a92" },
  ".cm-proposal-insert": { borderBottom: "2px dashed #5a9a92" },
  ".cm-proposal[data-proposal]::after": {
    content: "attr(data-proposal)",
    marginLeft: "0.5rem",
    padding: "0 0.375rem",
    borderRadius: "0.25rem",
    backgroundColor: "var(--color-teal-100)",
    color: "var(--color-teal-800)",
    fontFamily: "system-ui, sans-serif",
    fontSize: "0.6875rem",
    whiteSpace: "normal",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "inherit", maxHeight: "16rem" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "0.25rem 0.5rem" },
  ".cm-completionDetail": { marginLeft: "0.75rem", color: "var(--muted)", fontStyle: "normal", fontSize: "0.75rem" },
});
