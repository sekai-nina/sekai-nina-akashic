"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatFootnoteTime } from "@/lib/articles/footnotes";
import { youtubeId, youtubeTimeUrl } from "@/lib/video/watch";

export interface FootnotePopoverSource {
  no: number;
  label: string;
  url: string | null;
}

interface Open {
  no: number;
  at: number | null;
  /** 吹き出しの位置 (包みの左上から) */
  left: number;
  top: number;
}

/**
 * 本文の脚注 `[n]` (と、番号で出典を指すリンク `[[4|題名]]`) を押すと、その場に小さな吹き出しを出す (公開サイトの脚注の吹き出しに合わせる)。
 * 時刻つきの脚注 (`^[n@27:39]`) で出典が YouTube なら「▶ 27:39 から見る」(`&t=` 付き) を出し、
 * 下までスクロールせずに動画のその場面へ飛べる。
 *
 * 本文は描画済みの HTML なので、包みでクリックを拾う。`onPick` を渡すと (作業台) 押した番号も知らせる。
 * `sourceAnchor` が true なら「出典へ ↓」で記事の下の出典 (その時刻) へ送る
 */
export function FootnotePopover({
  sources,
  children,
  onPick,
  sourceAnchor = true,
}: {
  sources: FootnotePopoverSource[];
  children: ReactNode;
  onPick?: (no: number) => void;
  sourceAnchor?: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Open | null>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") setOpen(null);
        return;
      }
      const t = e.target as HTMLElement;
      if (t.closest("[data-footnote-popover]") || t.closest("a[data-source-no]")) return;
      setOpen(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const source = open ? sources.find((s) => s.no === open.no) : null;
  const yt = source ? youtubeId(source.url) : null;

  return (
    <div
      ref={wrap}
      className="relative"
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>("a[data-source-no]");
        if (!link || !wrap.current) return;
        e.preventDefault();
        const no = Number(link.dataset.sourceNo);
        const at = link.dataset.at != null && link.dataset.at !== "" ? Number(link.dataset.at) : null;
        const box = wrap.current.getBoundingClientRect();
        const r = link.getBoundingClientRect();
        const width = Math.min(320, box.width - 8);
        const left = Math.max(4, Math.min(r.left - box.left - 12, box.width - width - 4));
        setOpen({ no, at, left, top: r.bottom - box.top + 6 });
        onPick?.(no);
      }}
    >
      {children}
      {open && (
        <div
          data-footnote-popover=""
          role="dialog"
          aria-label={`出典 ${open.no}`}
          style={{ left: open.left, top: open.top, width: "min(320px, calc(100% - 8px))" }}
          className="absolute z-30 rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-lg"
        >
          <div className="flex items-start gap-2">
            <span className="shrink-0 font-mono text-xs text-slate-400">[{open.no}]</span>
            <span className="min-w-0 flex-1 break-words text-slate-800">{source?.label || "（この番号の出典がありません）"}</span>
            <button type="button" onClick={() => setOpen(null)} aria-label="閉じる" className="-mr-1 -mt-1 rounded-full px-2 text-slate-400 hover:text-slate-700">
              ×
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {open.at != null && yt ? (
              <a
                href={youtubeTimeUrl(yt, open.at)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center gap-1 rounded-full bg-red-600 px-3 text-sm font-semibold text-white hover:bg-red-700"
              >
                ▶ {formatFootnoteTime(open.at)} から見る
              </a>
            ) : open.at != null ? (
              <span className="text-xs text-slate-600">{formatFootnoteTime(open.at)} の場面</span>
            ) : source?.url ? (
              <a href={source.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm text-indigo-700 hover:underline">
                出典を開く ↗
              </a>
            ) : null}
            {sourceAnchor && (
              <a
                href={open.at != null ? `#src-${open.no}-t${open.at}` : `#src-${open.no}`}
                onClick={() => setOpen(null)}
                className="ml-auto inline-flex min-h-11 items-center text-xs text-slate-500 hover:underline"
              >
                出典へ ↓
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 記事の下の出典 1 行の下に並べる、本文で使った時刻 (「▶ 27:39 ▶ 28:24」)。押すとその秒から YouTube が開く。
 * 脚注の「出典へ」は `#src-<n>-t<秒>` でここを指す (指された時刻は色が付く)
 */
export function SourceTimes({ no, url, times }: { no: number; url: string | null; times: number[] }) {
  if (!times.length) return null;
  const yt = youtubeId(url);
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {times.map((sec) =>
        yt ? (
          <a
            key={sec}
            id={`src-${no}-t${sec}`}
            href={youtubeTimeUrl(yt, sec)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center rounded-full bg-red-50 px-2 py-1 text-xs font-semibold tabular-nums text-red-700 hover:bg-red-100 target:outline target:outline-2 target:outline-red-400 scroll-mt-16"
          >
            ▶ {formatFootnoteTime(sec)}
          </a>
        ) : (
          <span
            key={sec}
            id={`src-${no}-t${sec}`}
            className="inline-flex items-center rounded bg-slate-100 px-2 py-1 text-xs tabular-nums text-slate-600 target:outline target:outline-2 target:outline-slate-400 scroll-mt-16"
          >
            {formatFootnoteTime(sec)}
          </span>
        )
      )}
    </div>
  );
}
