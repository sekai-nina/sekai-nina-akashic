import Link from "next/link";
import type { Episode } from "@/lib/domain/shows";
import { SHOWS } from "@/lib/progress/shows";
import { formatDateJa } from "@/lib/utils";

export const minutes = (sec: number | null) => (sec ? `${Math.round(sec / 60)}分` : null);

/** 番組の回の並び。小さい絵と題と日付だけの罫線の行 (サイトの「最近の更新」と同じ) */
export function EpisodeList({ episodes, currentId }: { episodes: Episode[]; currentId?: string }) {
  return (
    <ul>
      {episodes.map((e) => (
        <li key={e.id} className="border-b border-slate-200">
          <Link href={`/shows/${e.id}`} aria-current={e.id === currentId ? "page" : undefined} className="group flex items-center gap-4 py-3">
            {e.thumbnailUrl ? (
              <img src={e.thumbnailUrl} alt="" className="aspect-video w-32 shrink-0 rounded-md object-cover sm:w-40" />
            ) : (
              <span className="aspect-video w-32 shrink-0 rounded-md bg-slate-100 sm:w-40" />
            )}
            <span className="min-w-0 flex-1">
              <span className="meta block">
                {SHOWS[e.show].label} {e.no}回
              </span>
              <span className="line-clamp-2 font-bold group-hover:text-teal-600 group-hover:underline">{e.name}</span>
              <span className="meta mt-0.5 block">{[formatDateJa(e.date), minutes(e.durationSec)].filter(Boolean).join(" · ")}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
