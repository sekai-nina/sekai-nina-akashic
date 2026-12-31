import Link from "next/link";
import { LOOK_BACK_ITEM, STUDIO_ITEM, navGroupsFor } from "@/lib/nav";

/**
 * 検索の最初の画面に並べる、ほかのページへのアイコン (公開サイトのトップと同じ形)。
 * 上のメニューと同じ行き先なので、先読みはしない (開くたびに Vercel を呼ぶ回数を増やさない)
 */
export function PageIcons({ role }: { role: string }) {
  const groups = navGroupsFor(role);
  const items = [
    ...(role === "viewer" ? [] : [STUDIO_ITEM]),
    // 「ライブの記事」の所には、見返す画面を置く
    ...groups.filter((g) => ["make", "site"].includes(g.key)).flatMap((g) => g.items.filter((i) => i.href !== "/ai-questions").map((i) => (i.href === "/lives/work" ? LOOK_BACK_ITEM : i))),
    ...groups.filter((g) => g.key === "tidy").flatMap((g) => g.items.slice(0, 1)),
  ];
  return (
    <nav aria-label="ほかのページ" className="mb-10 mt-2 flex flex-wrap justify-center gap-y-3 sm:mt-4">
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          prefetch={false}
          className="flex min-h-14 w-1/5 flex-col items-center justify-center gap-1.5 rounded-lg text-xs font-semibold hover:text-teal-600 sm:w-[5.6rem]"
        >
          <i.icon size={24} strokeWidth={1.6} />
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
