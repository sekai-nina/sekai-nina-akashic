"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SHOWS } from "@/lib/progress/shows";

const TABS = [{ href: "/progress/blog", label: "ブログの言葉記事" }, ...Object.values(SHOWS).map((s) => ({ href: `/progress/${s.key}`, label: s.label }))];

export function ProgressTabs() {
  const pathname = usePathname();
  return (
    <nav className="mt-4 mb-6 flex flex-wrap gap-2" aria-label="記事にするもの">
      {TABS.map((tab) => (
        <Link key={tab.href} href={tab.href} aria-current={pathname.startsWith(tab.href) ? "true" : undefined} className="chip">
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
