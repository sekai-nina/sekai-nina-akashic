"use client";

import { Fragment, memo, useMemo, useRef, useState, type ReactNode } from "react";
import { ClipMemo, type Memo } from "@/app/(main)/assets/[id]/clip-memo";
import { Lightbox } from "@/components/lightbox";
import type { BlogBody } from "@/lib/domain/look-back-blogs";
import type { PhotoSwap } from "@/lib/look-back/blog-versions";
import { QUOTED_LINE, quotedId, splitByRanges, splitByTerms } from "@/lib/text-ranges";
import { cn, IMG_PLACEHOLDER_RE } from "@/lib/utils";
import styles from "../../look-back.module.css";
import { PhotoSwitch } from "./photo-switch";

/** 選んでいる言葉。位置は content の文字の添字 */
export interface Pick { start: number; end: number }
export type TextLine = Pick;
/** 出す文の中身。ブログのほか、雑誌の本文・文字起こしにも使う */
export type TextBody = { [K in "content" | "images" | "clips" | "quoted" | "terms"]: BlogBody[K] } & { changes?: BlogBody["changes"]; date?: BlogBody["date"] };

interface Line { start: number; text: string }

function linesOf(content: string): Line[] {
  let at = 0;
  return content.split(/(?<=\n)/).map((text) => {
    const line = { start: at, text };
    at += text.length;
    return line;
  });
}

/** 前後の空白を落とした、押したときに選ぶ範囲。言葉の無い行 (空行・写真だけ) は null */
function wordsOf(line: Line): TextLine | null {
  const words = line.text.replace(IMG_PLACEHOLDER_RE, (m) => " ".repeat(m.length));
  const start = words.search(/\S/);
  return start < 0 ? null : { start: line.start + start, end: line.start + words.trimEnd().length };
}

/** 今の写真 `id` の場所に出す写真。前の方が多ければ、余りは最後の場所にまとめる (少なければ、その場所は空) */
function idsAt(swap: PhotoSwap, id: string, era: number): string[] {
  const { ids } = [swap.now, ...swap.past][era];
  const at = swap.now.ids.indexOf(id);
  return at === swap.now.ids.length - 1 ? ids.slice(at) : ids.slice(at, at + 1);
}

/**
 * 本文。1 行ずつ別の要素にして、押した行が分かるようにする。Safari は、行そのものに押した時の処理が無いと
 * click を出さない (親でまとめて受けられない) ので、行ごとに onClick を付ける。
 * 画像のほかは content をそのままの文字で出す (選んだ範囲を `locateSelection` で添字に直すため、改行も残す)
 */
export const BlogText = memo(function BlogText({ body, pick, onTapLine }: { body: TextBody; pick: Pick | null; onTapLine?: (line: TextLine) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<string | null>(null);
  // 差し替わった写真で、いま出している時期 (0 が今、1 が前)。番号は今の写真の先頭の id
  const [eras, setEras] = useState<Record<string, number>>({});
  const swapOf = useMemo(() => new Map((body.changes?.swaps ?? []).flatMap((s) => s.now.ids.map((id) => [id, s] as const))), [body.changes]);
  const lines = useMemo(() => linesOf(body.content), [body.content]);
  const clips = useMemo(() => body.clips.filter((c) => c.start >= 0), [body.clips]);
  const memos = useMemo(
    () =>
      new Map<string, Memo>([
        ...body.quoted.map((r) => [quotedId(r), { kind: "quoted", ...r.article }] as const),
        ...clips.filter((c) => c.note).map((c) => [c.id, { kind: "clip", note: c.note }] as const),
      ]),
    [body.quoted, clips]
  );

  const words = (from: number, to: number): ReactNode =>
    splitByRanges(from, to, clips, body.quoted, pick ? [pick.start, pick.end] : []).map((seg) => {
      const inner = splitByTerms(body.content.slice(seg.start, seg.end), body.terms).map((t, i) =>
        i % 2 === 1 ? (
          <mark key={i} data-hl="nina" className="rounded bg-amber-200 text-slate-900">
            {t}
          </mark>
        ) : (
          <Fragment key={i}>{t}</Fragment>
        )
      );
      const chosen = !!pick && pick.start < seg.end && pick.end > seg.start;
      if (!seg.clips.length && !seg.quoted.length && !chosen) return <Fragment key={seg.start}>{inner}</Fragment>;
      const ids = [...new Set([...seg.quoted.map(quotedId), ...seg.clips.filter((c) => c.note).map((c) => c.id)])];
      return (
        <mark
          key={seg.start}
          data-hl={chosen ? "pick" : seg.clips.length ? "clip" : "quoted"}
          // 言葉を選んでいる間は、吹き出しを出さない (押すと範囲が広がる)
          {...(ids.length && !pick ? { "data-memos": ids.join(" "), tabIndex: 0 } : {})}
          className={cn("rounded-sm box-decoration-clone text-slate-900", chosen ? styles.pick : seg.clips.length ? "bg-sky-100" : "bg-transparent", seg.quoted.length > 0 && QUOTED_LINE)}
        >
          {inner}
        </mark>
      );
    });

  return (
    <>
      <div ref={ref} data-text-content className={styles.text}>
        {lines.map((line) => {
          const range = wordsOf(line);
          let at = line.start;
          return (
            <div
              key={line.start}
              data-o={line.start}
              className={range ? styles.line : undefined}
              onClick={
                range && onTapLine
                  ? (e) => {
                      const on = e.target as Element;
                      if (on.closest("button") || (!pick && on.closest("mark[data-memos]"))) return;
                      onTapLine(range);
                    }
                  : undefined
              }
            >
              {line.text.split(new RegExp(`(${IMG_PLACEHOLDER_RE.source})`)).map((part, i) => {
                const from = at;
                at += part.length;
                if (i % 2 === 0) return part && <Fragment key={i}>{words(from, at)}</Fragment>;
                const id = part.slice(6, -2);
                const swap = swapOf.get(id);
                const era = swap ? (eras[swap.now.ids[0]] ?? 0) : 0;
                const photos = (swap ? idsAt(swap, id, era) : [id]).flatMap((x) => body.images[x] ?? []).map((src) => (
                  <button key={src} type="button" className={styles.photo} aria-label="写真を大きく見る" onClick={() => setImage(src)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={src} alt="" loading="lazy" />
                  </button>
                ));
                return (
                  <Fragment key={i}>
                    {photos}
                    {swap && id === swap.now.ids[swap.now.ids.length - 1] && (
                      <PhotoSwitch swap={swap} era={era} date={body.date ?? null} atPublish={!!body.changes?.first.atPublish} onChange={(n) => setEras((e) => ({ ...e, [swap.now.ids[0]]: n }))} />
                    )}
                  </Fragment>
                );
              })}
            </div>
          );
        })}
      </div>
      {!pick && <ClipMemo containerRef={ref} memos={memos} />}
      <Lightbox src={image} alt="" onClose={() => setImage(null)} />
    </>
  );
});
