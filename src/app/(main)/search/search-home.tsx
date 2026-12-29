import Link from "next/link";
import type { ClearanceLevel } from "@prisma/client";
import { STUDIO_ITEM, navGroupsFor } from "@/lib/nav";
import { listEpisodes } from "@/lib/domain/shows";
import { SHOWS } from "@/lib/progress/shows";
import { formatDateJa } from "@/lib/utils";

/** 何も探していないときの検索の画面。公開サイトのトップと同じく、ほかのページへのアイコンと新しいものを並べる */
export async function SearchHome({ user }: { user: { role: string; clearance: string } }) {
  const groups = navGroupsFor(user.role);
  const items = [
    ...(user.role === "viewer" ? [] : [STUDIO_ITEM]),
    ...groups.filter((g) => ["make", "site"].includes(g.key)).flatMap((g) => g.items.filter((i) => i.href !== "/ai-questions")),
    ...groups.filter((g) => g.key === "tidy").flatMap((g) => g.items.slice(0, 1)),
  ];
  const episodes = (await listEpisodes(user.clearance as ClearanceLevel, 8)).slice(0, 3);
  return (
    <>
      <nav aria-label="ほかのページ" className="mb-12 mt-4 flex flex-wrap justify-center gap-y-4">
        {items.map((i) => (
          <Link key={i.href} href={i.href} className="flex min-h-14 w-1/5 flex-col items-center gap-1.5 text-xs font-semibold hover:text-teal-600 sm:w-[5.6rem]">
            <i.icon size={24} strokeWidth={1.6} />
            {i.label}
          </Link>
        ))}
      </nav>
      {episodes.length > 0 && (
        <section>
          <div className="section-head">
            <h2>番組の新しい回</h2>
            <Link href="/shows" className="section-link">すべて見る →</Link>
          </div>
          <ul className="grid gap-4 sm:grid-cols-3">
            {episodes.map((e) => (
              <li key={e.id}>
                <Link href={`/shows/${e.id}`} className="card block h-full overflow-hidden max-sm:flex">
                  {e.thumbnailUrl && <img src={e.thumbnailUrl} alt="" className="aspect-video object-cover max-sm:w-36 max-sm:shrink-0 sm:w-full" />}
                  <span className="block min-w-0 p-3 sm:p-4">
                    <span className="meta block">{SHOWS[e.show].label} {e.no}回</span>
                    <span className="line-clamp-2 font-bold">{e.name}</span>
                    <span className="meta mt-1 block">{formatDateJa(e.date)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
