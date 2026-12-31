import Link from "next/link";
import type { ReactNode } from "react";

const TABS = [
  { key: "home", href: "/look-back", label: "続き" },
  { key: "blog", href: "/look-back/blog", label: "ブログ" },
  { key: "talk", href: "/look-back/talk", label: "トーク" },
  { key: "watch", href: "/watch", label: "番組" },
  { key: "lives", href: "/lives", label: "ライブ" },
  { key: "more", href: "/look-back/more", label: "ほか" },
] as const;

/** 「見返す」の見出しと棚のタブ (docs/look-back-design.md)。番組とライブの URL は前からのまま */
export function LookBackTabs({ current, children }: { current: (typeof TABS)[number]["key"]; children?: ReactNode }) {
  return (
    <>
      <div className="page-header flex flex-wrap items-baseline justify-between gap-x-4 max-md:!mb-1">
        <h1>見返す</h1>
        {children}
      </div>
      {/* 6 つを、いちばん狭いスマホ (320px) でも 1 段に収める */}
      <nav className="tab-row mb-6 max-md:mb-4 max-md:!flex-nowrap max-md:justify-between" aria-label="見返すもの">
        {TABS.map((t) => (
          <Link key={t.key} href={t.href} className="tab max-md:!px-1" aria-current={current === t.key ? "page" : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
    </>
  );
}
