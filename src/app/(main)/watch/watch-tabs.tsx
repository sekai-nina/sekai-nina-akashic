import Link from "next/link";
import type { ReactNode } from "react";

/** 「動画」の見出しと、番組 | ライブ のタブ。`/watch` と `/lives` の上に出す */
export function WatchTabs({ current, children }: { current: "watch" | "lives"; children?: ReactNode }) {
  return (
    <>
      <div className="page-header flex flex-wrap items-baseline justify-between gap-x-4 max-md:!mb-1">
        <h1>動画</h1>
        {children}
      </div>
      <nav className="tab-row mb-6 max-md:mb-4" aria-label="動画の種類">
        <Link href="/watch" className="tab" aria-current={current === "watch" ? "page" : undefined}>
          番組
        </Link>
        <Link href="/lives" className="tab" aria-current={current === "lives" ? "page" : undefined}>
          ライブ
        </Link>
      </nav>
    </>
  );
}
