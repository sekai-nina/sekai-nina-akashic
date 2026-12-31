import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import css from "@/app/(main)/lives/[id]/watch/live-watch.module.css";
import { SketchImage } from "@/components/sketch-image";

/**
 * セットリストの、同じ衣装で続けて歌った 1 まとまりと、曲の行の中身。
 * ライブを見返す画面 (`/lives/[id]/watch`) と、記事のセットリストの下見 (`article-setlist.tsx`) が使う
 */
export function SetlistBlock({
  pictures,
  onZoom,
  label,
  names,
  note,
  children,
}: {
  pictures: { key: string; no: number; name: string; src: string }[];
  onZoom: (picture: { src: string; alt: string }) => void;
  /** 「衣装 1」「アンコール」 */
  label?: string;
  /** 衣装の名前 */
  names?: string;
  note?: string;
  /** 曲の行 (`<li>`) */
  children: ReactNode;
}) {
  return (
    <div className={cn(css.block, pictures.length > 0 && css.pic)}>
      {pictures.length > 0 && (
        <div className="space-y-2">
          {pictures.map((p) => (
            <button key={p.key} type="button" className="block w-full cursor-zoom-in rounded-lg" aria-label={`衣装 ${p.no}の絵を大きく見る`} onClick={() => onZoom({ src: p.src, alt: p.name || `衣装 ${p.no}` })}>
              <SketchImage src={p.src} alt="" />
            </button>
          ))}
        </div>
      )}
      <div className={css.songs}>
        {(label || names) && (
          <h3 className="mb-1.5 text-lg font-bold leading-snug">
            {label && <span className="label !mb-0">{label}</span>}
            {names !== label && names}
          </h3>
        )}
        {note && <p className="meta mb-1">{note}</p>}
        <ol>{children}</ol>
      </div>
    </div>
  );
}

/** 曲番・出た印・曲名・センター・日の注記。押せる行と押せない行で外側の要素が違うので、中身だけ */
export function SongCells({ no, own, title, center, tag, when, thumb }: { no?: number; own: boolean; title: string; center: boolean; tag?: string; when?: string; /** 曲の絵。見返す画面だけ */ thumb?: ReactNode }) {
  return (
    <>
      <span className={css.no}>{no}</span>
      <span className={css.dot}>
        {own && (
          <>
            <span aria-hidden>●</span>
            <span className="sr-only">坂井新奈が出た曲</span>
          </>
        )}
      </span>
      {thumb}
      <span className={css.title}>
        {title}
        {center && <span className="ml-1.5 whitespace-nowrap text-xs font-bold text-teal-600">センター</span>}
        {tag && <span className="ml-1.5 whitespace-nowrap text-xs font-normal text-slate-500">{tag}</span>}
      </span>
      <span className={css.when}>{when}</span>
    </>
  );
}

export const songRowClass = (own: boolean) => cn(css.row, !own && css.out);
