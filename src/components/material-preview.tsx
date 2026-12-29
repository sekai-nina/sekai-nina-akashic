"use client";

import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { CLOSED_TEXTS, findExcerpt, previewTextLabel, type MaterialPreview as Preview, type PreviewText, type TweetPreview } from "@/lib/material/preview";
import { cn, formatDate } from "@/lib/utils";
import { formatTime } from "@/lib/video/watch";
import { materialTextsAction } from "@/lib/actions";
import { Lightbox } from "./lightbox";

/**
 * 素材の中身を一覧で読む部品 (`docs/article-studio-design.md` の「素材の中身を一覧で読む」)。
 * 文は切って出し、「続きを読む」でその場に全部開く。文そのものはボタンにしない (選んでコピーできるように)
 */

/** 押すと拡大する画像。読み込む前から高さを決めておく (一覧の位置が後からずれないように) */
export function ZoomImage({ src, fullSrc, alt, className }: { src: string; fullSrc?: string | null; alt: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [fullFailed, setFullFailed] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`画像を拡大: ${alt || "画像"}`} className="block max-w-full cursor-zoom-in">
        {/* eslint-disable-next-line @next/next/no-img-element -- R2 / Drive のサムネイル。最適化の中継を通さない */}
        <img src={src} alt={alt} loading="lazy" className={cn("max-w-full rounded object-contain object-left hover:opacity-90", className)} />
      </button>
      <Lightbox src={open ? (fullFailed ? src : (fullSrc ?? src)) : null} alt={alt} onClose={() => setOpen(false)} onError={() => setFullFailed(true)} />
    </>
  );
}

export interface CardImage {
  src: string;
  fullSrc: string | null;
}

export interface MaterialScene {
  id: string;
  sec: number;
  /** その時刻の字幕 */
  line: string;
  note: string;
}

/** 既定値。毎回新しい配列にすると、描くたびに高さを測り直す */
const NO_SCENES: MaterialScene[] = [];
/** 畳んでいるときに出す場面の数 */
const CLOSED_SCENES = 3;
/** 畳んだカードで確実に見えている文字数の目安 (欄がいちばん狭いとき) */
const VISIBLE_CHARS = { normal: 80, dense: 40 } as const;
const CLAMP = { normal: "line-clamp-6", dense: "line-clamp-3" } as const;

export function MaterialBody({
  assetId,
  preview,
  excerpt = "",
  excerptLabel = "抜粋",
  note = "",
  scenes = NO_SCENES,
  onSeek,
  dense = false,
  open,
  onOpenChange,
  emptyText = null,
  bare = false,
  load = materialTextsAction,
}: {
  assetId: string | null;
  preview: Preview | null;
  excerpt?: string;
  excerptLabel?: string;
  note?: string;
  /** 動画の場面 (見返しメモ) */
  scenes?: MaterialScene[];
  onSeek?: (sec: number) => void;
  /** 素材の多い一覧。切る行数を減らす */
  dense?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 何も無いときの文 */
  emptyText?: ReactNode;
  /** 企画の素材でない一覧。抜粋が無いのは当たり前なので「抜粋なし」と断らない */
  bare?: boolean;
  /** 全文の読み込みの差し替え (テスト用) */
  load?: (assetId: string) => Promise<PreviewText[]>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  const [full, setFull] = useState<PreviewText[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const heads = preview?.texts ?? [];
  const texts = open && full ? full : heads;
  const talk = preview?.talk ?? false;
  // トークの抜粋は、文の中で印を付ける (同じ文を 2 回出さない)
  const talkText = talk ? texts.find((t) => t.type === "message_body") : undefined;
  // ただし畳んでいて印が切れる所にあるときは、抜粋も別に出す
  const mark = talkText && excerpt ? findExcerpt(talkText.text, excerpt) : null;
  const inTalk = !!mark && (open || mark.to <= VISIBLE_CHARS[dense ? "dense" : "normal"]);
  // 場面があれば、畳んでいる間は字幕・文字起こしの書き出しより場面を見せる
  const closedTexts = heads.filter((t) => scenes.length === 0 || (t.type !== "caption" && t.type !== "transcript")).slice(0, CLOSED_TEXTS);
  const shownTexts = (open ? texts : closedTexts).filter((t) => t.text);
  const shownScenes = open ? scenes : scenes.slice(0, CLOSED_SCENES);
  const hasMore = heads.some((t) => t.more);
  const needsFull = hasMore && !full;
  const hidden = closedTexts.length < heads.length || scenes.length > CLOSED_SCENES;

  // 行数で切れているか。欄の幅を変えたとき・隠れていたタブを開いたときにも測り直す
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setClipped([...el.querySelectorAll<HTMLElement>("[data-clamp]")].some((p) => p.scrollHeight > p.clientHeight + 1));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, preview, excerpt, note, scenes]);

  async function readAll() {
    onOpenChange(true);
    if (!assetId || !needsFull || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const all = await load(assetId);
      if (all.length) setFull(all);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  const clamp = open ? "" : dense ? CLAMP.dense : CLAMP.normal;
  const para = cn("whitespace-pre-wrap break-words", clamp);
  const empty = !excerpt && !note && scenes.length === 0 && heads.length === 0;
  if (empty) return emptyText ? <p className="mt-1 text-[0.72rem] text-slate-400">{emptyText}</p> : null;

  return (
    <div ref={ref} className="mt-1 space-y-1 text-xs leading-relaxed text-slate-700">
      {excerpt && !inTalk && (
        <blockquote className="border-l-2 border-indigo-300 pl-1.5">
          <Label>{excerptLabel}</Label>
          <p data-clamp className={para}>{excerpt}</p>
        </blockquote>
      )}
      {shownScenes.length > 0 && (
        <ul className="space-y-1">
          {shownScenes.map((s) => (
            <li key={s.id} className="flex items-start gap-1.5">
              <button
                type="button"
                disabled={!onSeek}
                onClick={() => onSeek?.(s.sec)}
                aria-label={`${formatTime(s.sec)} から見返す`}
                className="shrink-0 rounded-full bg-indigo-50 px-2 text-[0.72rem] tabular-nums text-indigo-700 enabled:hover:bg-indigo-100"
              >
                {formatTime(s.sec)}
              </button>
              <div className="min-w-0 flex-1">
                {s.line && <p data-clamp className={cn("whitespace-pre-wrap break-words", !open && "line-clamp-2")}>「{s.line}」</p>}
                {s.note && <p data-clamp className={cn("whitespace-pre-wrap break-words text-slate-500", !open && "line-clamp-2")}>{s.note}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {note && (
        <p data-clamp className={cn(para, "text-slate-500")}>メモ: {note}</p>
      )}
      {shownTexts.map((t, i) => (
        <div key={`${t.type}:${i}`}>
          {t.type !== "message_body" && <Label>{t.type === "body" && !excerpt ? `${open && full ? "本文" : "本文の書き出し"}${bare ? "" : "（抜粋なし）"}` : previewTextLabel(t.type)}</Label>}
          <p data-clamp className={cn(para, t.type === "message_body" ? "text-slate-800" : "text-slate-600")}>
            <Marked text={t.text} excerpt={excerpt} label={excerptLabel} />
            {t.more && "…"}
          </p>
        </div>
      ))}
      {failed && <p className="text-[0.72rem] text-red-700">続きを読めませんでした。もう一度押してください</p>}
      {open && full?.some((t) => t.more) && assetId && (
        <Link href={`/assets/${assetId}`} target="_blank" className="text-[0.72rem] text-indigo-700 hover:underline">
          長いので途中までです。残りはアセットの画面で →
        </Link>
      )}
      {(clipped || hidden || hasMore) && (
        <div className="flex gap-3">
          {/* 開閉は同じボタンの文を替える (キーボードの位置を失わない) */}
          <FoldButton onClick={() => (open && !needsFull ? onOpenChange(false) : void readAll())} disabled={loading} expanded={open}>
            {loading ? <Loader2 size={11} className="animate-spin" /> : open && !needsFull ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
            {open && !needsFull ? "閉じる" : excerpt && !talk && hasMore ? "本文を読む" : "続きを読む"}
          </FoldButton>
          {open && needsFull && !loading && (
            <FoldButton onClick={() => onOpenChange(false)} expanded>
              <ChevronUp size={11} /> 閉じる
            </FoldButton>
          )}
        </div>
      )}
    </div>
  );
}

/** 開閉をカードごとに持つ `MaterialBody`。`text` だけ渡せば、渡した文を切って出す */
export function FoldingMaterial({ text, preview, ...rest }: { text?: string; preview?: Preview | null } & Omit<Partial<ComponentProps<typeof MaterialBody>>, "open" | "onOpenChange" | "preview">) {
  const [open, setOpen] = useState(false);
  const own = useMemo<Preview | null>(() => (text ? { talk: true, texts: [{ type: "message_body", text, more: false }] } : null), [text]);
  return <MaterialBody assetId={null} {...rest} preview={preview ?? own} open={open} onOpenChange={setOpen} />;
}

/** 文の中の抜粋に印を付ける */
function Marked({ text, excerpt, label }: { text: string; excerpt: string; label: string }) {
  const at = excerpt ? findExcerpt(text, excerpt) : null;
  if (!at) return text;
  return (
    <>
      {text.slice(0, at.from)}
      <mark className="rounded-sm bg-amber-100 text-inherit" title={label}>{text.slice(at.from, at.to)}</mark>
      {text.slice(at.to)}
    </>
  );
}

/** X のポスト (企画に貼ったもの・レポ) の文と写真。1 件ずつ開閉し、`open` (まとめて開く) が変わったらそれに合わせる */
export function TweetBody({ tweet, dense, open = false }: { tweet: TweetPreview; dense?: boolean; open?: boolean }) {
  const [own, setOwn] = useState<{ base: boolean; open: boolean } | null>(null);
  const preview = useMemo<Preview>(() => ({ talk: true, texts: tweet.text ? [{ type: "message_body", text: tweet.text, more: false }] : [] }), [tweet.text]);
  return (
    <div className="mt-1">
      <p className="text-[0.72rem] text-slate-400 line-clamp-1">
        {tweet.author}
        {tweet.tweetedAt && ` · ${formatDate(tweet.tweetedAt, true)}`}
      </p>
      <MaterialBody assetId={null} preview={preview} dense={dense} open={own?.base === open ? own.open : open} onOpenChange={(o) => setOwn({ base: open, open: o })} />
      <ImageStrip images={tweet.images} alt={`${tweet.author} の写真`} />
    </div>
  );
}

/** 横に並べる写真 (押すと拡大。元の画像があればそれで) */
export function ImageStrip({ images, alt }: { images: (string | CardImage)[]; alt: string }) {
  if (images.length === 0) return null;
  return (
    <div className="mt-1 flex gap-1 overflow-x-auto">
      {images.map((i) => (typeof i === "string" ? { src: i, fullSrc: null } : i)).map(({ src, fullSrc }) => (
        <div key={src} className="shrink-0">
          <ZoomImage src={src} fullSrc={fullSrc} alt={alt} className="h-20 w-20 bg-slate-100 object-cover object-center" />
        </div>
      ))}
    </div>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <span className="block text-[0.72rem] text-slate-400">{children}</span>;
}

function FoldButton({ children, onClick, disabled, expanded }: { children: ReactNode; onClick: () => void; disabled?: boolean; expanded: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-expanded={expanded} className="inline-flex min-h-6 items-center gap-0.5 text-[0.72rem] text-indigo-700 hover:underline disabled:opacity-50">
      {children}
    </button>
  );
}
