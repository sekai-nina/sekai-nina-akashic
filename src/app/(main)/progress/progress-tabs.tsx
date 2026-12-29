"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SHOWS } from "@/lib/progress/shows";
import { MATERIAL_SOURCE_KEYS } from "@/lib/clip-progress/material-items";
import { MATERIAL_PROGRESS_LABELS as L, MATERIAL_SOURCE_LABELS } from "@/lib/utils";

const ARTICLE_TABS = [
  { href: "/progress/blog", label: "ブログ → 言葉記事" },
  ...Object.values(SHOWS).map((s) => ({ href: `/progress/${s.key}`, label: s.label })),
];

export function ProgressTabs() {
  const pathname = usePathname();
  return (
    <div>
      <p className="mt-4 text-xs font-semibold text-slate-500">{L.clipProgress}</p>
      <nav className="mt-1.5 flex flex-wrap gap-1.5" aria-label={L.clipProgress}>
        {MATERIAL_SOURCE_KEYS.map((key) => (
          <Link key={key} href={`/progress/materials/${key}`}
            aria-current={pathname === `/progress/materials/${key}` || pathname.startsWith(`/progress/materials/${key}/`) ? "true" : undefined}
            className="chip !min-h-9 !px-3">
            {MATERIAL_SOURCE_LABELS[key]}
          </Link>
        ))}
      </nav>
      <p className="mt-4 text-xs font-semibold text-slate-500">{L.articleProgress}</p>
      <nav className="mt-1.5 mb-5 flex flex-wrap gap-1.5" aria-label={L.articleProgress}>
        {ARTICLE_TABS.map((tab) => (
          <Link key={tab.href} href={tab.href}
            aria-current={pathname.startsWith(tab.href) ? "true" : undefined}
            className="chip !min-h-9 !px-3">
            {tab.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
