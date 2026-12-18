"use client";

import { COVERAGE_LABELS } from "@/lib/utils";
import { SCENE_LABELS } from "@/lib/video-scenes/labels";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useState, useEffect, type ComponentProps } from "react";
import {
  Search,
  ListChecks,
  Inbox,
  Archive,
  Hammer,
  Users,
  UserPlus,
  LogOut,
  Menu,
  X,
  LayoutDashboard,
  Tag,
  MessageCircle,
  Image,
  Network,
  BarChart3,
  MapPin,
  CalendarHeart,
  Twitter,
  Grid3x3,
  FileText,
  Activity,
  Sparkles,
  Wallet,
  MessageCircleQuestion,
  Scissors,
  Music,
  ListMusic,
  Lightbulb,
  Power,
  Radar,
  Instagram,
  Megaphone,
  Clapperboard,
  ScanFace,
} from "lucide-react";
import { QuickCreateModal } from "@/components/quick-create-modal";

interface SidebarProps {
  user: { name: string; role: string; avatarUrl?: string | null };
  /** クリップ (#41) の件数。プールが見えないクリアランスでは 0 */
  clipCount?: number;
}

const navItems = [
  { href: "/search", label: "検索", icon: Search },
  // 記事を書く場所 (旧「企画」の一覧を兼ねる。docs/article-studio-design.md)
  { href: "/studio", label: "作業台", icon: Hammer },
  { href: "/gallery", label: "ギャラリー", icon: Image },
  { href: "/assets", label: "Assets", icon: Archive },
  { href: "/inbox", label: "Inbox", icon: Inbox },
  { href: "/entities", label: "エンティティ", icon: Tag },
  { href: "/faces", label: "顔の確認", icon: ScanFace },
  { href: "/video-scenes", label: SCENE_LABELS.title, icon: Clapperboard },
  { href: "/places", label: "聖地マップ", icon: MapPin },
  { href: "/anniversaries", label: "記念日", icon: CalendarHeart },
  { href: "/announcements", label: "お知らせ", icon: Megaphone },
  { href: "/clips", label: "クリップ", icon: Scissors },
  { href: "/articles", label: "記事", icon: FileText },
  { href: "/testimonials", label: "口コミ管理", icon: MessageCircle },
  { href: "/repo", label: "レポ収集", icon: Twitter },
  { href: "/mentions", label: "X 言及監視", icon: Radar },
  { href: "/meetgreets", label: "ミーグリ", icon: Sparkles },
  { href: "/lives", label: "ライブ", icon: Music },
  { href: "/progress", label: "記事化の進捗", icon: ListChecks },
  { href: "/songs", label: "曲", icon: ListMusic },
  { href: "/discoveries", label: "今日の発見", icon: Lightbulb },
  { href: "/coverage", label: COVERAGE_LABELS.title, icon: Grid3x3 },
  { href: "/ai-questions", label: "案内AIへの質問", icon: MessageCircleQuestion },
  { href: "/graph", label: "グラフ", icon: Network },
  { href: "/analysis", label: "テキスト分析", icon: BarChart3 },
  { href: "/dashboard", label: "ダッシュボード", icon: LayoutDashboard },
  { href: "/status", label: "ステータス", icon: Activity },
];

const adminItems = [
  { href: "/admin/ai", label: "案内AI の運転", icon: Power },
  { href: "/admin/sketch", label: "スケッチ生成の設定", icon: Sparkles },
  { href: "/admin/article-prompts", label: "記事 AI のプロンプト", icon: FileText },
  { href: "/admin/insta", label: "Instagram の監視対象", icon: Instagram },
  { href: "/admin/tiktok", label: "TikTok の監視対象", icon: Clapperboard },
  { href: "/costs", label: "コスト", icon: Wallet },
  { href: "/admin/users", label: "ユーザー管理", icon: Users },
  { href: "/admin/invitations", label: "招待管理", icon: UserPlus },
];

/**
 * サイドバーのリンク。表示中は Link 既定のプリフェッチ（loading.tsx まで。DB クエリは走らない）で、
 * マウスが乗っている間だけページ全体をプリフェッチする。全リンクを常時フルにすると、
 * 遷移や保存のたびに ~30 ページが同時に描画されて接続プールがあふれる（P2028）。
 */
function NavLink(props: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [hovered, setHovered] = useState(false);
  return (
    <Link
      {...props}
      prefetch={hovered ? true : null}
      onPointerEnter={(e) => {
        // タップでもフルにすると遷移と競合して同じページを二重に描画する
        if (e.pointerType === "mouse") setHovered(true);
        props.onPointerEnter?.(e);
      }}
      onPointerLeave={(e) => {
        setHovered(false);
        props.onPointerLeave?.(e);
      }}
    />
  );
}

export function Sidebar({ user, clipCount = 0 }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  // ページ遷移時にメニューを閉じる
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  async function handleSignOut() {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  return (
    <>
      {/* モバイルヘッダー */}
      <header className="md:hidden fixed top-0 left-0 right-0 z-40 flex h-[calc(3rem+env(safe-area-inset-top))] items-center gap-2 border-b border-slate-200 bg-white pt-[env(safe-area-inset-top)] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-label={open ? "メニューを閉じる" : "メニューを開く"}
          aria-expanded={open}
          className="flex h-11 w-11 items-center justify-center rounded-full text-slate-600 active:bg-slate-100"
        >
          {open ? <X size={20} /> : <Menu size={20} />}
        </button>
        <img src="/icon-96.jpg" alt="" className="w-6 h-6 rounded-md" />
        <span className="text-sm font-bold tracking-tight">Akashic</span>
        {/* 記事を書く入口はメニューを開かなくても見えるように */}
        <Link
          href="/studio"
          className={`ml-auto inline-flex h-9 items-center gap-1 rounded-full border px-3 text-xs font-medium ${
            pathname.startsWith("/studio") ? "border-indigo-600 bg-indigo-600 text-white" : "border-indigo-200 bg-indigo-50 text-indigo-700 active:bg-indigo-100"
          }`}
        >
          <Hammer size={14} />
          作業台
        </Link>
      </header>

      {/* オーバーレイ */}
      {open && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-black/30 touch-none"
          onClick={() => setOpen(false)}
        />
      )}

      {/* サイドバー本体 */}
      <aside
        className={`
          fixed md:static z-50 top-0 left-0 h-dvh md:h-full w-64 md:w-56 pt-[env(safe-area-inset-top)] md:pt-0 pl-[env(safe-area-inset-left)]
          flex flex-col border-r border-slate-200 bg-white
          transition-transform duration-200 ease-in-out
          ${open ? "translate-x-0" : "-translate-x-full"} md:translate-x-0
        `}
      >
        <div className="shrink-0 border-b border-slate-200 px-4 py-3 flex items-center gap-2.5">
          <img src="/icon-96.jpg" alt="" className="w-8 h-8 rounded-md" />
          <div>
            <h1 className="text-sm font-bold tracking-tight leading-tight">Akashic</h1>
            <p className="text-xs text-slate-500 leading-tight">Sekai Nina</p>
          </div>
        </div>
        {/* New asset (desktop only — mobile uses floating FAB) */}
        <div className="hidden md:block shrink-0 px-3 py-2 border-b border-slate-200">
          <QuickCreateModal />
        </div>
        <nav className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-1 px-2 py-3">
          {navItems.map((item) => {
            const active = "exact" in item && item.exact
              ? pathname === item.href
              : pathname.startsWith(item.href);
            return (
              <NavLink
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${
                  active
                    ? "bg-slate-100 font-medium text-slate-900"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                }`}
              >
                <item.icon size={16} />
                {item.label}
                {item.href === "/clips" && clipCount > 0 && (
                  <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-700 tabular-nums">
                    {clipCount}
                  </span>
                )}
              </NavLink>
            );
          })}
          {user.role === "admin" && (
            <>
              <div className="mx-3 my-2 border-t border-slate-100" />
              {adminItems.map((item) => {
                const active = pathname.startsWith(item.href);
                return (
                  <NavLink
                    key={item.href}
                    href={item.href}
                    className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${
                      active
                        ? "bg-slate-100 font-medium text-slate-900"
                        : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    }`}
                  >
                    <item.icon size={16} />
                    {item.label}
                  </NavLink>
                );
              })}
            </>
          )}
        </nav>
        <div className="shrink-0 border-t border-slate-200 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-2">
            {user.avatarUrl ? (
              <img src={user.avatarUrl} alt="" className="w-6 h-6 rounded-full" />
            ) : null}
            <p className="text-xs font-medium">{user.name}</p>
          </div>
          <button
            onClick={handleSignOut}
            className="mt-1 flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700"
          >
            <LogOut size={12} />
            ログアウト
          </button>
        </div>
      </aside>
    </>
  );
}
