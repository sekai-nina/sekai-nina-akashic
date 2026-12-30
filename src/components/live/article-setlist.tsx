"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import css from "@/app/(main)/lives/[id]/watch/live-watch.module.css";
import { useStudio } from "@/app/(main)/studio/studio-context";
import { Lightbox } from "@/components/lightbox";
import { buildSetlist, countParts, type LiveInfo, type SetBlock } from "@/lib/live/site-setlist";
import { cn } from "@/lib/utils";
import { SetlistBlock, SongCells, songRowClass } from "./setlist-block";

/**
 * ライブの記事の、サイトに出る形のセットリスト (曲の流れ・出た曲・センター・衣装の絵)。記事の設定欄 (`live:`) から出す。
 * 本文の文字ではないので、プレビューと記事の詳細では、サイトと同じ所 (最初の `## ` の手前) に点線の枠で置く
 */
export function ArticleSetlist({ live, dossierId, className }: { live: LiveInfo; /** 直せる人にだけ渡す */ dossierId?: string | null; className?: string }) {
  const setlist = useMemo(() => buildSetlist(live), [live]);
  const [show, setShow] = useState(0);
  const [big, setBig] = useState<{ src: string; alt: string } | null>(null);
  const view = setlist?.views[Math.min(show, setlist.views.length - 1)];
  return (
    <section aria-label="セットリスト（サイトに出る形）" data-article-setlist className={cn("rounded-lg border border-dashed border-slate-300 px-3 py-3", className)}>
      <p className="meta">本文には入っていない、Akashic が並べる部分</p>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 className="text-xl font-bold">セットリスト</h2>
        <FixLinks dossierId={dossierId} />
      </div>
      {!view && <EmptyNote live={live} />}
      {setlist?.switchable && (
        <div role="group" aria-label="公演" className="mt-2 flex flex-wrap gap-1.5">
          {setlist.views.map((v, i) => (
            <button key={i} type="button" className="chip" aria-pressed={i === show} onClick={() => setShow(i)}>
              {v.name}
            </button>
          ))}
        </div>
      )}
      {view && (
        <div className={css.fit}>
          {view.counts.length > 0 && (
            <p className="mt-2 text-sm">
              <span className={css.dot} aria-hidden>●</span> 坂井新奈が出た曲　{countParts(view.counts).join("、")}
            </p>
          )}
          {view.missing.map((name) => (
            <p key={name} className="meta">{name && `${name}の`}セットリストはまだありません</p>
          ))}
          {view.blocks.some((b) => b.picture) && <p className="meta mt-1">※ 衣装をもとにした、本人の顔を描かないAI生成イラストです。</p>}
          {view.blocks.map((b, i) => (
            <SetlistBlock
              key={i}
              pictures={b.picture ? [{ key: b.picture.outfit.id, no: b.picture.no, name: b.picture.outfit.name ?? "", src: b.picture.outfit.image }] : []}
              onZoom={setBig}
              label={blockLabel(b)}
              names={b.picture ? (b.picture.again ? undefined : b.picture.outfit.name) : b.names.map((n) => n.name + (n.when ? `（${n.when}）` : "")).join("、") || undefined}
              note={b.picture && !b.picture.again ? b.picture.outfit.note : undefined}
            >
              {b.songs.map((s, k) => (
                <li key={k} className={songRowClass(s.participated !== false)}>
                  <SongCells
                    no={s.no}
                    own={!!s.participated}
                    title={s.title}
                    center={s.center}
                    tag={s.participated === undefined ? "参加は未確認" : s.unsure ? "この衣装かは未確認" : undefined}
                    when={s.when}
                  />
                </li>
              ))}
            </SetlistBlock>
          ))}
          {view.sources.length > 0 && (
            <p className="meta mt-3">
              出典:{" "}
              {view.sources.map((s, i) => {
                const text = view.sources.length > 1 ? `${s.label}（${s.name}）` : s.label;
                return (
                  <span key={i}>
                    {i > 0 && "、"}
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                        {text} <ExternalLink size={10} className="inline" aria-hidden />
                      </a>
                    ) : (
                      text
                    )}
                  </span>
                );
              })}
            </p>
          )}
        </div>
      )}
      <Lightbox src={big?.src ?? null} alt={big?.alt ?? ""} onClose={() => setBig(null)} />
    </section>
  );
}

/** 編集タブの本文の中 (サイトで入る所) に出す 1 行。押すとプレビューのセットリストへ */
export function ArticleSetlistRow({ live, dossierId, onShow }: { live: LiveInfo; dossierId?: string | null; onShow: () => void }) {
  const setlist = useMemo(() => buildSetlist(live), [live]);
  return (
    <div data-article-setlist-row className="my-2 rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-1.5 text-sm leading-normal">
      <p>
        <b>セットリスト</b>
        <span className="meta ml-2">サイトではここに出ます（本文には入っていません）</span>
      </p>
      {setlist ? (
        <p>
          坂井新奈が出た曲 {setlist.views.flatMap((v) => (v.counts.length ? [(setlist.switchable ? `${v.name}は` : "") + countParts(v.counts).join("、")] : [])).join("、")}
          {live.outfits.length > 0 && `・衣装 ${live.outfits.length} 着`}
        </p>
      ) : (
        <EmptyNote live={live} />
      )}
      <div className="flex flex-wrap items-center gap-x-4">
        {setlist && (
          <button type="button" className="section-link min-h-11" onClick={onShow}>
            セットリストと衣装を見る
          </button>
        )}
        <FixLinks dossierId={dossierId} />
      </div>
    </div>
  );
}

function EmptyNote({ live }: { live: LiveInfo }) {
  return (
    <p className="meta">
      セットリストはまだありません。{live.outfits.length > 0 && `衣装 ${live.outfits.length} 着は「衣装」としてサイトに出ます。`}
    </p>
  );
}

/** 作業台ではその場でタブを開き、ほかの画面からは作業台のタブへ移る */
function FixLinks({ dossierId }: { dossierId?: string | null }) {
  const studio = useStudio();
  if (!dossierId) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-4">
      {([["setlist", "曲を直す"], ["sketch", "衣装を直す"]] as const).map(([tab, label]) =>
        studio ? (
          <button key={tab} type="button" className="section-link min-h-11" onClick={() => studio.openTab(tab)}>
            {label}
          </button>
        ) : (
          <Link key={tab} href={`/studio/${dossierId}?tab=${tab}`} className="section-link min-h-11">
            {label}
          </Link>
        ),
      )}
    </span>
  );
}

const blockLabel = (b: SetBlock): string | undefined =>
  [b.section, b.picture && `衣装 ${b.picture.no}${b.picture.again ? " をもう一度" : ""}`, !b.section && b.scene, b.outfitUnknown && "衣装がまだ分からない曲"].filter(Boolean).join("・") || undefined;
