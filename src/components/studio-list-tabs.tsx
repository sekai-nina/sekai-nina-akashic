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
    <nav aria-label="作業台の一覧" className={cn("mb-4 flex gap-1 border-b border-slate-200", className)}>
      {TABS.map((tab) => {
        const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "tap -mb-px border-b-2 px-4 py-2 text-sm",
              active ? "border-indigo-600 font-medium text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
