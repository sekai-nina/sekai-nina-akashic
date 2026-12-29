"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { TextType } from "@prisma/client";
import { ArrowRight, Check, Loader2, Plus, Quote, X } from "lucide-react";
import { removeItemAction } from "@/app/(main)/dossiers/actions";
import { blockquote } from "@/lib/article-workflow/render";
import { locateSelection } from "@/lib/text-selection";
import { IMG_PLACEHOLDER_RE, TEXT_TYPE_LABELS, cn } from "@/lib/utils";
import { useStudio } from "../studio-context";
import { studioAddExcerptAction, studioNextBlogAction } from "./actions";

export interface ExcerptSource {
  assetId: string;
  title: string;
  texts: { id: string; textType: TextType; content: string }[];
}

export interface ExcerptRow {
  itemId: string;
  assetId: string;
  excerpt: string;
  textType: string | null;
  start: number | null;
  end: number | null;
}

type Picked = { assetId: string; title: string; textType: TextType; text: string; start: number; end: number };

/**
 * 言葉記事の「抜粋」タブ。ブログ (や記事) の本文をなぞって範囲を選び、企画の抜粋にする。
 * 抜粋がそのまま記事の引用になる (テンプレート `quote_blog`)。記事が既にあれば、抜粋を本文の末尾に引用で足せる。
 * 選んだ範囲は、ボタンを押すまで残す (押したときにブラウザの選択が外れても消えないように)
 */
export function ExcerptTab({
  dossierId,
  sources,
  excerpts,
  article,
  editable,
}: {
  dossierId: string;
  sources: ExcerptSource[];
  excerpts: ExcerptRow[];
  article: { id: string; shortId: string } | null;
  editable: boolean;
}) {
  const studio = useStudio();
  const body = studio?.editor?.body ?? "";
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const sourcesRef = useRef(sources);
  useEffect(() => {
    sourcesRef.current = sources;
  }, [sources]);

  useEffect(() => {
    if (!editable) return;
    // マウスでもタッチでも拾えるよう selectionchange で見る。選択が外れても (ボタンを押したときなど) 前の範囲は消さない
    function onChange() {
      const sel = window.getSelection();
      const container = containerRef.current;
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !container) return;
      const range = sel.getRangeAt(0);
      if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
      const panel = (n: Node) =>
        (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement)?.closest<HTMLElement>("[data-text-id]") ?? null;
      const el = panel(range.startContainer);
      if (!el || el !== panel(range.endContainer)) return;
      const source = sourcesRef.current.find((s) => s.assetId === el.dataset.assetId);
      const text = source?.texts.find((t) => t.id === el.dataset.textId);
      const contentEl = el.querySelector<HTMLElement>("[data-text-content]");
      if (!source || !text || !contentEl) return;
      const located = locateSelection(range, contentEl, text.content);
      if (!located) return;
      setError(null);
      setPicked({ assetId: source.assetId, title: source.title, textType: text.textType, ...located });
    }
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [editable]);

  function addPicked() {
    if (!picked) return;
    const p = picked;
    setError(null);
    startTransition(async () => {
      const res = await studioAddExcerptAction(dossierId, p.assetId, {
        caption: p.title,
        excerpt: p.text,
        excerptType: p.textType,
        excerptStart: p.start,
        excerptEnd: p.end,
      });
      if (!res.ok) return setError(res.error);
      setPicked(null);
      window.getSelection()?.removeAllRanges();
    });
  }

  function remove(itemId: string) {
    setError(null);
    startTransition(async () => {
      try {
        await removeItemAction(itemId, dossierId);
      } catch {
        setError("外せませんでした");
      }
    });
  }

  function next() {
    setError(null);
    startTransition(async () => {
      const res = await studioNextBlogAction(sources[0]?.assetId ?? null);
      if (!res.ok) return setError(res.error);
      router.push(res.href);
    });
  }

  /** 記事の本文の末尾に引用で足す (記事の生成と同じ形。出典の番号は付けない) */
  function appendToBody(excerpt: string) {
    studio?.apiRef.current?.transformBody((b) => {
      const trimmed = b.replace(/\s+$/, "");
      return `${trimmed}${trimmed ? "\n\n" : ""}${blockquote(excerpt)}\n`;
    });
    studio?.showPane("body");
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[0.72rem] text-slate-500">
          本文をなぞって選び「抜粋に入れる」。抜粋がそのまま記事の引用になります
        </p>
        {editable && (
          <button
            type="button"
            onClick={next}
            disabled={pending}
            className="shrink-0 inline-flex items-center gap-1 h-7 px-2.5 rounded-full border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            title="進捗 (ブログ → 言葉記事) の、このブログより古い未着手のブログを開く"
          >
            次のブログへ
            <ArrowRight className="h-3 w-3" />
          </button>
        )}
      </div>

      {article && (
        <Link href={`/quotes/${article.shortId}`} className="inline-flex items-center gap-1 text-xs text-indigo-700 hover:underline">
          <Quote className="h-3 w-3" />
          名言集に載せる一節を選ぶ
        </Link>
      )}

      {editable && picked && (
        <div className="sticky top-0 z-10 rounded-md border border-indigo-200 bg-indigo-50 p-2 shadow-sm">
          <p className="line-clamp-3 text-xs text-slate-700">{picked.text}</p>
          <div className="mt-1.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={addPicked}
              disabled={pending}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full bg-slate-900 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
              抜粋に入れる
            </button>
            <button
              type="button"
              onClick={() => setPicked(null)}
              className="inline-flex items-center h-7 px-2 rounded-full text-xs text-slate-500 hover:bg-white"
              aria-label="選んだ範囲を取り消す"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}

      <section>
        <h3 className="text-xs font-semibold text-slate-600">抜粋 {excerpts.length}</h3>
        {excerpts.length === 0 ? (
          <p className="mt-1 text-[0.72rem] text-slate-400">まだありません</p>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {excerpts.map((ex) => {
              const inBody = !!article && body.includes(blockquote(ex.excerpt));
              return (
                <li key={ex.itemId} className="rounded-md border border-slate-200 bg-white p-2">
                  <p className="whitespace-pre-wrap border-l-2 border-amber-300 pl-2 text-xs text-slate-700">{ex.excerpt}</p>
                  {editable && (
                    <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1.5">
                      {article &&
                        (inBody ? (
                          <span className="inline-flex items-center gap-0.5 text-[0.72rem] text-emerald-700">
                            <Check className="h-3 w-3" />
                            本文にあります
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => appendToBody(ex.excerpt)}
                            className="inline-flex items-center gap-1 h-6 px-2 rounded-full border border-indigo-200 bg-indigo-50 text-[0.72rem] text-indigo-700 hover:bg-indigo-100"
                          >
                            <Plus className="h-3 w-3" />
                            本文の末尾に入れる
                          </button>
                        ))}
                      <button
                        type="button"
                        onClick={() => remove(ex.itemId)}
                        disabled={pending}
                        className="inline-flex items-center h-6 px-2 rounded-full border border-slate-200 text-[0.72rem] text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        外す
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div ref={containerRef} className="space-y-3">
        {sources.length === 0 ? (
          <p className="text-[0.72rem] text-slate-400">企画に本文のある素材がありません</p>
        ) : (
          sources.map((s) =>
            s.texts.map((t) => (
              <section key={t.id} data-text-id={t.id} data-asset-id={s.assetId} className="rounded-md border border-slate-200 bg-white p-3">
                <h3 className="mb-1.5 text-xs font-medium text-slate-600">
                  {s.title}
                  <span className="ml-1.5 rounded bg-teal-100 px-1.5 py-0.5 text-[0.72rem] text-teal-700">
                    {TEXT_TYPE_LABELS[t.textType] ?? t.textType}
                  </span>
                </h3>
                <TextWithMarks
                  content={t.content}
                  ranges={excerpts.flatMap((ex) =>
                    ex.assetId === s.assetId && ex.textType === t.textType && ex.start != null && ex.end != null
                      ? [{ start: ex.start, end: ex.end }]
                      : []
                  )}
                />
              </section>
            ))
          )
        )}
      </div>
    </div>
  );
}

/**
 * 本文を描く。描画テキストは「画像のプレースホルダを除いた content」と一致させる (`locateSelection` がそれを前提に
 * 添字へ直す)。画像は出さない。抜粋済みの範囲は色を付ける (テキストは変えない)
 */
function TextWithMarks({ content, ranges }: { content: string; ranges: { start: number; end: number }[] }) {
  const parts = content.split(new RegExp(`(${IMG_PLACEHOLDER_RE.source})`));
  let cursor = 0;
  return (
    <div data-text-content className="select-text whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
      {parts.map((part, i) => {
        const at = cursor;
        cursor += part.length;
        if (new RegExp(`^${IMG_PLACEHOLDER_RE.source}$`).test(part)) return null;
        const bounds = new Set([0, part.length]);
        for (const r of ranges) {
          if (r.start > at && r.start < at + part.length) bounds.add(r.start - at);
          if (r.end > at && r.end < at + part.length) bounds.add(r.end - at);
        }
        const cuts = [...bounds].sort((a, b) => a - b);
        return (
          <span key={i}>
            {cuts.slice(0, -1).map((s, j) => {
              const e = cuts[j + 1];
              const covered = ranges.some((r) => r.start < at + e && r.end > at + s);
              const seg = part.slice(s, e);
              return covered ? (
                <mark key={j} className={cn("rounded-sm bg-amber-100 text-inherit")}>
                  {seg}
                </mark>
              ) : (
                <span key={j}>{seg}</span>
              );
            })}
          </span>
        );
      })}
    </div>
  );
}
