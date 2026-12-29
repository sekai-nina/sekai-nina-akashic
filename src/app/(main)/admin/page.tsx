import Link from "next/link";
import { redirect } from "next/navigation";
import { Clapperboard, FileText, KeyRound, Instagram, Power, Sparkles, UserPlus, Users, Wallet, type LucideIcon } from "lucide-react";
import { auth } from "@/lib/auth";

/**
 * 設定 (admin だけ)。サイドバーに並んでいた管理の 8 項目をここにまとめる (docs/sidebar-nav-design.md)。
 * 各ページの URL は変えない。
 */
const SECTIONS: { label: string; items: { href: string; label: string; description: string; icon: LucideIcon }[] }[] = [
  {
    label: "人",
    items: [
      { href: "/admin/users", label: "ユーザー管理", description: "ユーザーの追加・役割とクリアランスの変更", icon: Users },
      { href: "/admin/invitations", label: "招待管理", description: "招待リンクの発行と取り消し", icon: UserPlus },
    ],
  },
  {
    label: "AI",
    items: [
      { href: "/admin/ai", label: "案内AI の運転", description: "案内AI「ふぃたん」を止める・動かす", icon: Power },
      { href: "/admin/discord", label: "Discord からの公開・削除", description: "止める・再開する、削除に使う 6 桁の登録、押した記録", icon: KeyRound },
      { href: "/admin/article-prompts", label: "記事 AI のプロンプト", description: "企画 → 記事の AI のルール文", icon: FileText },
      { href: "/admin/sketch", label: "スケッチ生成の設定", description: "ミーグリのスケッチの基準とプロンプト", icon: Sparkles },
      { href: "/costs", label: "コスト", description: "LLM の利用量・残りのクレジット", icon: Wallet },
    ],
  },
  {
    label: "監視対象",
    items: [
      { href: "/admin/insta", label: "Instagram の監視対象", description: "insta-watch が見るアカウント", icon: Instagram },
      { href: "/admin/tiktok", label: "TikTok の監視対象", description: "tiktok-watch が見るアカウント", icon: Clapperboard },
    ],
  },
];

export default async function AdminPage() {
  const session = await auth();
  if (session?.user?.role !== "admin") redirect("/search");

  return (
    <div className="max-w-3xl mx-auto">
      <h1 className="max-md:sr-only text-2xl font-bold text-slate-900">設定</h1>
      {SECTIONS.map((section) => (
        <section key={section.label} className="mt-6">
          <h2 className="mb-2 text-xs font-semibold text-slate-500">{section.label}</h2>
          <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white">
            {section.items.map((item) => (
              <Link key={item.href} href={item.href} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 active:bg-slate-100">
                <item.icon size={18} className="shrink-0 text-slate-500" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-slate-900">{item.label}</span>
                  <span className="block truncate text-xs text-slate-500">{item.description}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
