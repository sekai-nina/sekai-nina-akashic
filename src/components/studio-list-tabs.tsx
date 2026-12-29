"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * 作業台の一覧のタブ (企画 | 記事 | 進捗)。記事の一覧と記事化の進捗はサイドバーから外し、作業台の入口の別の切り口として
 * ここから辿る (docs/sidebar-nav-design.md)。URL は今のまま
 */
const TABS = [
  { href: "/studio", label: "企画" },
  { href: "/articles", label: "記事" },
  { href: "/progress", label: "進捗" },
];

export function StudioListTabs({ className }: { className?: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label="作業台の一覧" className={cn("tab-row mb-6", className)}>
      {TABS.map((tab) => {
        const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className="tab"
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
