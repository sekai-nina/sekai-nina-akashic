"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import type { TextType } from "@prisma/client";
import { Quote, Check, ExternalLink, Scissors, Loader2, Plus } from "lucide-react";
import { addAssetToDossierAction } from "@/app/(main)/dossiers/actions";
import { AddToDossier } from "@/components/add-to-dossier";
import { AddToArticle, type PickerArticle } from "@/components/add-to-article";
import { ClipDialog, type ClipDraft } from "@/components/clip-dialog";
import { cn, IMG_PLACEHOLDER_RE } from "@/lib/utils";
import { locateSelection } from "@/lib/text-selection";
import type { QuotedRange } from "@/lib/articles/asset-references";
import { rememberScroll, useRestoreScroll } from "./scroll-return";
import { ClipMemo, type Memo } from "./clip-memo";
import { TextRevisions, type TextRevision } from "./text-revisions";

const TEXT_TYPE_LABELS: Record<string, string> = {
  title: "タイトル",
  body: "本文",
  description: "説明",
  message_body: "メッセージ本文",
  ocr: "OCR",
  transcript: "文字起こし",
  note: "メモ",
  extracted: "抽出テキスト",
  annotation: "注釈",
};

interface EmbeddedImage {
  thumbnailUrl: string | null;
  title: string;
}

/** テキストの持ち主のアセット。親の画面に子アセットの本文を並べるとき (#405) に付ける */
export interface TextOwner {
  id: string;
  title: string;
  thumbnailUrl: string | null;
  /** 見出しに出す番号 (雑誌のページ順など)。1 始まり */
  position: number;
}

interface AssetText {
  id: string;
  textType: string;
  content: string;
  /** 省略時は `assetId` のアセットのテキスト。付いていれば引用・クリップの宛先はこのアセット */
  owner?: TextOwner;
}

interface EditableDossier {
  id: string;
  title: string;
}

/** 本文上に色付けする範囲 (クリップ済みの抜粋。#41)。位置は content の文字添字 */
export interface TextRange {
  id: string;
  start: number;
  end: number;
  /** クリップのメモ。色に乗せる・触れると出す。空なら出さない */
  note: string;
}

interface TextsSectionProps {
  assetId: string;
  assetTitle: string;
  /** 見出し。既定は「テキスト」 */
  heading?: string;
  texts: AssetText[];
  /** 抜粋の紐づけ先候補。空配列なら記事ボタンを出さない */
  articles?: PickerArticle[];
  embeddedImages: Record<string, EmbeddedImage>;
  editableDossiers: EditableDossier[];
  /** クリップを作れるか (admin / member)。フローターに「クリップ」を出す */
  canClip?: boolean;
  /** テキスト id → クリップ済みの範囲 */
  clipRanges?: Record<string, TextRange[]>;
  /** テキスト id → 記事に引用済みの範囲。下線を引き、選んだ所が重なったら知らせる */
  quotedRanges?: Record<string, QuotedRange[]>;
  /** 言及ハイライト語彙（?hl=nina 時のみ非空。長い語が先＝交替の優先順） */
  highlightTerms?: string[];
  /** 抜粋の追加先 (`?dossier=`, #206)。あればフローターから 1 クリックで足せる */
  targetDossier?: EditableDossier | null;
  /** テキスト id → 本文の版 (新しい順、#262)。2 版以上あるテキストだけ履歴を出す */
  revisions?: Record<string, TextRevision[]>;
}

type Selection = {
  /** 引用・クリップの宛先 (選択したテキストの持ち主) */
  assetId: string;
  assetTitle: string;
  text: string;
  textType: string;
  /** content 内の位置。DOM から復元できなかったときは undefined (文字列だけ渡す) */
  start?: number;
  end?: number;
  rect: DOMRect;
  /** 選んだ範囲をもう引用している記事の題 */
  quotedIn?: string[];
} | null;

export function TextsSection({
  assetId,
  assetTitle,
  heading = "テキスト",
  texts,
  embeddedImages,
  editableDossiers,
  articles = [],
  canClip = false,
  clipRanges = {},
  quotedRanges = NO_QUOTED,
  highlightTerms = [],
  targetDossier = null,
  revisions = {},
}: TextsSectionProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeSelection, setActiveSelection] = useState<Selection>(null);
  // クリップのフォームはフローターの外 (このコンポーネント) で持つ。フローターは選択が
  // 解除されると消えるので、その中にダイアログを置くと入力中に巻き添えで閉じる
  const [clipDraft, setClipDraft] = useState<(ClipDraft & { assetId: string }) | null>(null);
  // 親が毎回新しい配列を渡してくるので、mouseup ハンドラの購読し直しを避けるため ref で持つ
  const textsRef = useRef(texts);
  const assetIdRef = useRef(assetId);
  const assetTitleRef = useRef(assetTitle);
  const quotedRef = useRef(quotedRanges);
  useEffect(() => {
    quotedRef.current = quotedRanges;
    textsRef.current = texts;
    assetIdRef.current = assetId;
    assetTitleRef.current = assetTitle;
  }, [texts, assetId, assetTitle, quotedRanges]);

  // 本文中の画像から戻ってきたときに、元のスクロール位置に復帰させる。
  // 子アセットの本文の欄 (#405) は本文中の画像を持たないので復帰はしない (同じページの
  // 本文の欄と取り合いになり、戻り先を先に消費してしまう)
  const hasOwners = texts.some((t) => t.owner);
  useRestoreScroll(hasOwners ? null : assetId, containerRef);

  const memos = useMemo(
    () =>
      new Map<string, Memo>([
        ...Object.values(quotedRanges).flat().map((r) => [quotedId(r), { kind: "quoted", ...r.article }] as const),
        ...Object.values(clipRanges).flat().filter((r) => r.note).map((r) => [r.id, { kind: "clip", note: r.note }] as const),
      ]),
    [clipRanges, quotedRanges]
  );
  const hasQuoted = texts.some((t) => quotedRanges[t.id]?.length);

  useEffect(() => {
    if (!canClip && editableDossiers.length === 0 && articles.length === 0) return;

    function handleUp(e: MouseEvent) {
      // フローター自身（およびそこから開くピッカー）の中のクリックは無視する。
      // 無視しないと、フォーカス移動で選択が collapse され、操作の途中で
      // フローターごとアンマウントされてしまう。
      // ピッカーのパネルは createPortal で body 直下に出ているため、DOM 上は
      // フローターの子孫にならない。data-picker-panel を別途見る必要がある。
      const target = e.target as Element | null;
      if (isInsideFloater(target)) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setActiveSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const container = containerRef.current;
      if (!container) return;

      // Selection must start AND end within our container
      if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
        setActiveSelection(null);
        return;
      }

      const startPanel = nearestPanel(range.startContainer);
      const endPanel = nearestPanel(range.endContainer);
      if (!startPanel || startPanel !== endPanel) {
        // Don't allow cross-panel selections
        setActiveSelection(null);
        return;
      }

      const rect = range.getBoundingClientRect();
      const textType = startPanel.dataset.textType ?? "body";

      // 選択範囲を content の文字添字に直す (クリップの位置と本文ハイライトに使う)
      const source = textsRef.current.find((t) => t.id === startPanel.dataset.textId);
      // 子アセットの本文なら、引用・クリップはその子アセットに付ける (#405)
      const owner = source?.owner
        ? { assetId: source.owner.id, assetTitle: source.owner.title || "(無題)" }
        : { assetId: assetIdRef.current, assetTitle: assetTitleRef.current };
      const contentEl = startPanel.querySelector<HTMLElement>("[data-text-content]");
      const located =
        source && contentEl ? locateSelection(range, contentEl, source.content) : null;
      if (located) {
        const quotedIn = (quotedRef.current[source!.id] ?? [])
          .filter((r) => r.start < located.end && r.end > located.start)
          .map((r) => r.article.title);
        setActiveSelection({ ...owner, text: located.text, textType, start: located.start, end: located.end, rect, quotedIn: [...new Set(quotedIn)] });
        return;
      }
      const text = sel.toString().trim();
      if (!text) {
        setActiveSelection(null);
        return;
      }
      setActiveSelection({ ...owner, text, textType, rect });
    }

    function handleDown(e: MouseEvent) {
      // Dismiss when clicking outside the floater
      const target = e.target as Element | null;
      if (isInsideFloater(target)) return;
      // Wait for the mouseup event to recompute selection
    }

    document.addEventListener("mouseup", handleUp);
    document.addEventListener("mousedown", handleDown);
    return () => {
      document.removeEventListener("mouseup", handleUp);
      document.removeEventListener("mousedown", handleDown);
    };
  }, [editableDossiers.length, articles.length, canClip]);

  return (
    <div className="side-sec">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="label shrink-0">{heading}</h2>
        {(canClip || editableDossiers.length > 0) && (
          <span className="text-[0.72rem] text-slate-400">
            本文を選択すると{canClip ? "クリップや" : ""}企画への引用追加ができます
          </span>
        )}
      </div>

      {hasQuoted && (
        <p className="-mt-1 mb-3 text-[0.72rem] text-slate-500">
          <span className={QUOTED_LINE}>下線</span>は、もう記事に引用した言葉です。乗せるか押すと、どの記事かが出ます
        </p>
      )}

      <div ref={containerRef}>
        <ul className="space-y-8">
          {groupByOwner(texts).map((group) => {
            const items = group.texts.map((text) => (
              <li
                key={text.id}
                data-text-id={text.id}
                data-text-type={text.textType}
                className=""
              >
                <div className="mb-1.5">
                  <span className="kind">
                    {TEXT_TYPE_LABELS[text.textType] ?? text.textType}
                  </span>
                </div>
                <RichTextContent
                  content={text.content}
                  embeddedImages={embeddedImages}
                  highlightTerms={highlightTerms}
                  ranges={clipRanges[text.id] ?? []}
                  quoted={quotedRanges[text.id] ?? []}
                  onImageNavigate={(imageAssetId, imageEl) =>
                    rememberScroll(assetId, imageAssetId, imageEl)
                  }
                />
              </li>
            ));
            if (!group.owner) return items;
            return (
              <li key={`owner-${group.owner.id}`} className="flex gap-3 items-start">
                <OwnerThumbnail owner={group.owner} />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/assets/${group.owner.id}`}
                    className="inline-block mb-1.5 text-xs text-slate-500 hover:text-indigo-600 hover:underline select-none"
                  >
                    <span className="tabular-nums text-slate-400 mr-1">{group.owner.position}.</span>
                    {group.owner.title || "(無題)"}
                  </Link>
                  <ul className="space-y-2">{items}</ul>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <ClipMemo containerRef={containerRef} memos={memos} />

      {/* 版の履歴は選択範囲 (containerRef) の外に置く。旧版の文字列をクリップできないように */}
      {texts.some((t) => (revisions[t.id]?.length ?? 0) > 1) && (
        <div className="mt-3 space-y-2">
          {texts.map((text) => (
            <TextRevisions
              key={text.id}
              label={TEXT_TYPE_LABELS[text.textType] ?? text.textType}
              revisions={revisions[text.id] ?? []}
            />
          ))}
        </div>
      )}

      {activeSelection && (
        <ExcerptFloater
          selection={activeSelection}
          assetId={activeSelection.assetId}
          assetTitle={activeSelection.assetTitle}
          editableDossiers={editableDossiers}
          targetDossier={targetDossier}
          articles={articles}
          canClip={canClip}
          onClip={() => {
            setClipDraft({
              assetId: activeSelection.assetId,
              excerpt: activeSelection.text,
              excerptType: activeSelection.textType,
              excerptStart: activeSelection.start,
              excerptEnd: activeSelection.end,
            });
            setActiveSelection(null);
          }}
          onDone={() => setActiveSelection(null)}
        />
      )}

      {canClip && (
        <ClipDialog
          assetId={clipDraft?.assetId ?? assetId}
          hasTexts
          open={clipDraft !== null}
          onOpenChange={(open) => {
            if (!open) setClipDraft(null);
          }}
          draft={clipDraft ?? undefined}
        />
      )}
    </div>
  );
}

/** 続けて並んだ同じ持ち主のテキストをまとめる。持ち主の無いテキストは owner: undefined の 1 群 */
function groupByOwner(texts: AssetText[]): { owner?: TextOwner; texts: AssetText[] }[] {
  const groups: { owner?: TextOwner; texts: AssetText[] }[] = [];
  for (const t of texts) {
    const last = groups.at(-1);
    if (last && last.owner?.id === t.owner?.id) last.texts.push(t);
    else groups.push({ owner: t.owner, texts: [t] });
  }
  return groups;
}

/**
 * 子アセット (ページ画像など) のサムネイル。画像を見ながら本文を選べるように横に出す。
 * 横のタイトルと同じリンクなので、タブ移動と読み上げからは外す (二重にしない)
 */
function OwnerThumbnail({ owner }: { owner: TextOwner }) {
  return (
    <Link
      href={`/assets/${owner.id}`}
      className="shrink-0 w-20 sm:w-28 select-none"
      tabIndex={-1}
      aria-hidden
    >
      {owner.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={owner.thumbnailUrl}
          alt=""
          className="w-full aspect-[3/4] object-cover object-top rounded border border-slate-200 hover:opacity-90 transition-opacity"
          loading="lazy"
        />
      ) : (
        <div className="w-full aspect-[3/4] rounded border border-dashed border-slate-200 bg-slate-50" />
      )}
    </Link>
  );
}

/**
 * フローター本体、またはそこから開いたピッカーのパネル内か。
 * パネルは createPortal で body 直下に出るので closest だけでは辿れない。
 */
function isInsideFloater(target: Element | null): boolean {
  return !!target?.closest("[data-excerpt-floater], [data-picker-panel]");
}

function nearestPanel(node: Node): HTMLLIElement | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return el ? (el.closest("li[data-text-id]") as HTMLLIElement | null) : null;
}

function regexEscape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * テキストを一致語で分割し、一致箇所を <mark data-hl="nina"> に置き換えた React ノード列を返す。
 * dangerouslySetInnerHTML を使わない（XSS 安全）。capture group 付き split のため
 * 奇数インデックスが一致セグメント。terms は長い語が先（「坂井新奈」>「坂井」）。
 */
function highlightNodes(text: string, terms: string[], keyBase: string): ReactNode {
  if (terms.length === 0 || !text) return text;
  const re = new RegExp(`(${terms.map(regexEscape).join("|")})`, "gi");
  const segs = text.split(re);
  if (segs.length === 1) return text;
  return segs.map((seg, i) =>
    i % 2 === 1 ? (
      <mark
        key={`${keyBase}-${i}`}
        data-hl="nina"
        className="bg-amber-200 text-slate-900 rounded px-0.5"
      >
        {seg}
      </mark>
    ) : (
      seg
    )
  );
}

/** 記事に引用済みの印。クリップは地の色、こちらは下線なので、重なっても両方見える */
const QUOTED_LINE = "underline decoration-purple-500 decoration-2 underline-offset-[5px]";
/** 既定値を毎回新しい {} にすると、描き直しのたびに吹き出しの中身を作り直す */
const NO_QUOTED: Record<string, QuotedRange[]> = {};
/** 吹き出しに出すときの id。同じ記事の引用が重なっても 1 回だけ出す */
const quotedId = (r: QuotedRange) => `quoted:${r.article.shortId}`;

/**
 * 範囲 (クリップ済みの抜粋と、記事に引用済みの所) で本文を切り分ける。重なりは境界で分割し、
 * どれかに含まれていれば印を付ける (clips / quoted はかかっているもの)。境界は content の添字。
 * 返す配列は隙間なく content を覆う
 */
function splitByRanges(
  partStart: number,
  partEnd: number,
  ranges: TextRange[],
  quoted: QuotedRange[]
): { start: number; end: number; clips: TextRange[]; quoted: QuotedRange[] }[] {
  const bounds = new Set<number>([partStart, partEnd]);
  for (const r of [...ranges, ...quoted]) {
    if (r.start > partStart && r.start < partEnd) bounds.add(r.start);
    if (r.end > partStart && r.end < partEnd) bounds.add(r.end);
  }
  const sorted = [...bounds].sort((a, b) => a - b);
  const over = (start: number, end: number) => (r: { start: number; end: number }) => r.start < end && r.end > start;
  const out: { start: number; end: number; clips: TextRange[]; quoted: QuotedRange[] }[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    out.push({ start, end, clips: ranges.filter(over(start, end)), quoted: quoted.filter(over(start, end)) });
  }
  return out;
}

function RichTextContent({
  content,
  embeddedImages,
  highlightTerms = [],
  ranges = [],
  quoted = [],
  onImageNavigate,
}: {
  content: string;
  embeddedImages: Record<string, EmbeddedImage>;
  highlightTerms?: string[];
  /** クリップ済みの範囲。content の添字 */
  ranges?: TextRange[];
  /** 記事に引用済みの範囲。content の添字 */
  quoted?: QuotedRange[];
  /** 本文中の画像から離れる直前に呼ばれる（戻ってきたときの復元用） */
  onImageNavigate?: (imageAssetId: string, imageEl: HTMLElement) => void;
}) {
  // 分割と添字変換 (domToContentOffset) で同じパターンを使う。ズレると選択位置が狂う
  const parts = content.split(new RegExp(`(${IMG_PLACEHOLDER_RE.source})`));
  // 各 part の content 内での開始位置 (範囲の切り分けに使う)
  let cursor = 0;
  const offsets = parts.map((part) => {
    const at = cursor;
    cursor += part.length;
    return at;
  });
  return (
    // data-text-content: 範囲選択を content の添字に直すときの基準 (locateSelection)。
    // この要素の描画テキストは、画像プレースホルダを除いた content と一致していなければならない
    <div data-text-content className="whitespace-pre-wrap leading-[1.9] select-text">
      {parts.map((part, i) => {
        const match = part.match(/^\{\{IMG:([a-zA-Z0-9_-]+)\}\}$/);
        if (match) {
          const assetId = match[1];
          const img = embeddedImages[assetId];
          if (img?.thumbnailUrl) {
            return (
              <Link
                key={i}
                href={`/assets/${assetId}`}
                onClick={(e) => onImageNavigate?.(assetId, e.currentTarget)}
                className="block my-2 select-none"
                contentEditable={false}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={img.thumbnailUrl}
                  alt={img.title || ""}
                  className="max-w-full rounded-lg border border-slate-200 hover:opacity-90 transition-opacity"
                  loading="lazy"
                />
              </Link>
            );
          }
          return null;
        }
        const partStart = offsets[i];
        const segments = splitByRanges(partStart, partStart + part.length, ranges, quoted);
        if (segments.length <= 1 && !segments[0]?.clips.length && !segments[0]?.quoted.length) {
          return <span key={i}>{highlightNodes(part, highlightTerms, `hl-${i}`)}</span>;
        }
        return (
          <span key={i}>
            {segments.map((seg) => {
              const text = content.slice(seg.start, seg.end);
              const nodes = highlightNodes(text, highlightTerms, `hl-${i}-${seg.start}`);
              const memos = [...new Set([...seg.quoted.map(quotedId), ...seg.clips.filter((r) => r.note).map((r) => r.id)])];
              return seg.clips.length || seg.quoted.length ? (
                <mark
                  key={seg.start}
                  data-hl={seg.clips.length ? "clip" : "quoted"}
                  // 記事かメモがあれば ClipMemo が出す。無ければブラウザーの小さな説明だけ
                  {...(memos.length ? { "data-memos": memos.join(" "), tabIndex: 0 } : { title: "クリップ済み" })}
                  className={cn(
                    "text-slate-900 rounded-sm box-decoration-clone",
                    seg.clips.length ? "bg-sky-100" : "bg-transparent px-0",
                    seg.quoted.length > 0 && QUOTED_LINE
                  )}
                >
                  {nodes}
                </mark>
              ) : (
                <span key={seg.start}>{nodes}</span>
              );
            })}
          </span>
        );
      })}
    </div>
  );
}

function ExcerptFloater({
  selection,
  assetId,
  assetTitle,
  editableDossiers,
  targetDossier,
  articles,
  canClip,
  onClip,
  onDone,
}: {
  selection: NonNullable<Selection>;
  assetId: string;
  assetTitle: string;
  editableDossiers: EditableDossier[];
  targetDossier: EditableDossier | null;
  articles: PickerArticle[];
  canClip: boolean;
  onClip: () => void;
  onDone: () => void;
}) {
  const [confirmation, setConfirmation] = useState<{ id: string; title: string } | null>(null);
  const [articleConfirmation, setArticleConfirmation] = useState<string | null>(null);
  const [addingToTarget, startAddToTarget] = useTransition();
  const [targetError, setTargetError] = useState<string | null>(null);

  function addToTarget() {
    if (!targetDossier) return;
    setTargetError(null);
    startAddToTarget(async () => {
      try {
        await addAssetToDossierAction(targetDossier.id, assetId, {
          caption: assetTitle,
          excerpt: selection.text,
          excerptType: selection.textType as TextType,
          excerptStart: selection.start,
          excerptEnd: selection.end,
        });
        // 上の帯の抜粋数は Action の revalidatePath が返す描き直しで更新される (router.refresh() は要らない)
        setConfirmation(targetDossier);
      } catch {
        setTargetError("追加できませんでした");
      }
    });
  }

  // 選択範囲の上・中央に出す。ボタンの数で幅が変わるので実寸を測って中央に寄せ、画面端で切れないよう clamp する
  const floaterRef = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const quotedIn = selection.quotedIn ?? [];
  const quotedKey = quotedIn.join("\n");
  useLayoutEffect(() => {
    const el = floaterRef.current;
    setSize({ width: el?.offsetWidth ?? 0, height: el?.offsetHeight ?? 0 });
  }, [confirmation, articleConfirmation, targetError, canClip, editableDossiers.length, articles.length, quotedKey]);
  // rect はビューポート座標なので fixed でそのまま置ける (main は relative なので absolute だとずれる)
  const margin = 8;
  // 引用済みの知らせや折り返しで高くなっても、選んだ言葉に重ならない。上に入らなければ画面の端で止める
  const top = Math.max(margin, selection.rect.top - Math.max(38, height + 4));
  const center = selection.rect.left + selection.rect.width / 2;
  const left = Math.max(margin, Math.min(center - width / 2, window.innerWidth - width - margin));

  useEffect(() => {
    if (!confirmation && !articleConfirmation) return;
    const t = setTimeout(() => onDone(), 3500);
    return () => clearTimeout(t);
  }, [confirmation, articleConfirmation, onDone]);

  if (articleConfirmation) {
    return (
      <div
        ref={floaterRef}
        data-excerpt-floater
        style={{ position: "fixed", top, left, zIndex: 60 }}
        className="bg-emerald-600 text-white rounded-lg shadow-lg px-3 py-1.5 flex items-center gap-2"
      >
        <Check className="h-3.5 w-3.5" />
        <span className="text-[0.72rem]">
          記事「<span className="font-semibold">{articleConfirmation}</span>」に紐づけました
        </span>
      </div>
    );
  }

  if (confirmation) {
    return (
      <div
        ref={floaterRef}
        data-excerpt-floater
        style={{ position: "fixed", top, left, zIndex: 60 }}
        className="bg-emerald-600 text-white rounded-lg shadow-lg px-3 py-1.5 flex items-center gap-2"
      >
        <Check className="h-3.5 w-3.5" />
        <span className="text-[0.72rem]">
          「<span className="font-semibold">{confirmation.title}</span>」に引用を追加しました
        </span>
        <Link
          href={`/studio/${confirmation.id}`}
          className="inline-flex items-center gap-0.5 text-[0.72rem] underline underline-offset-2 hover:text-emerald-100"
        >
          開く <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
    );
  }

  return (
    <div
      ref={floaterRef}
      data-excerpt-floater
      style={{ position: "fixed", top, left, zIndex: 60 }}
      className="bg-slate-950 text-white rounded-lg shadow-lg px-2 py-1 flex flex-wrap items-center gap-x-2 gap-y-1 w-max max-w-[calc(100vw-1rem)]"
    >
      {quotedIn.length > 0 && (
        // 幅はボタンの列に合わせる (長い題で横に広げない)
        <p role="status" className="basis-full w-0 min-w-full border-b border-white/20 pb-1 text-xs font-semibold text-amber-200">
          この部分は「{quotedIn[0]}」{quotedIn.length > 1 && `ほか ${quotedIn.length - 1} 本`}で引用済み
        </p>
      )}
      <Quote className="h-3 w-3" />
      <span className="text-[0.72rem]">この箇所を引用</span>
      {targetDossier && (
        <button
          type="button"
          onClick={addToTarget}
          disabled={addingToTarget}
          title={`「${targetDossier.title}」に抜粋を追加`}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs bg-indigo-500 hover:bg-indigo-400 disabled:opacity-60"
        >
          {addingToTarget ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          <span>言葉記事に追加</span>
        </button>
      )}
      {targetError && <span className="text-[0.72rem] text-red-300">{targetError}</span>}
      {canClip && (
        <button
          type="button"
          onClick={onClip}
          title="クリップ (記事未定のまま取っておく)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs border border-sky-300 text-sky-100 hover:bg-sky-600/60"
        >
          <Scissors className="h-3.5 w-3.5" />
          <span>クリップ</span>
        </button>
      )}
      <AddToDossier
        assetId={assetId}
        dossiers={editableDossiers}
        defaultCaption={assetTitle}
        excerpt={{
          text: selection.text,
          textType: selection.textType,
          textStart: selection.start,
          textEnd: selection.end,
        }}
        variant="button"
        onAdded={(id, title) => setConfirmation({ id, title })}
      />
      {articles.length > 0 && (
        <AddToArticle
          assetId={assetId}
          articles={articles}
          defaultLabel={assetTitle}
          excerpt={{
            text: selection.text,
            textType: selection.textType,
            textStart: selection.start,
            textEnd: selection.end,
          }}
          variant="button"
          onAdded={(_id, title) => setArticleConfirmation(title)}
        />
      )}
      <button
        type="button"
        onClick={onDone}
        className="text-white/60 hover:text-white text-[0.72rem] ml-1"
      >
        ×
      </button>
    </div>
  );
}
