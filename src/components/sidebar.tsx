"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useState, useEffect, type ComponentProps } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, LayoutGrid, LogOut, X } from "lucide-react";
import { QuickCreateModal } from "@/components/quick-create-modal";
import {
  SEARCH_ITEM,
  SETTINGS_ITEM,
  STUDIO_ITEM,
  isActive,
  navGroupsFor,
  pageTitleFor,
  type NavGroup,
  type NavItem,
} from "@/lib/nav";
import { cn } from "@/lib/utils";

interface SidebarProps {
  user: { name: string; role: string; avatarUrl?: string | null };
  /** クリップ (#41) の件数。プールが見えないクリアランスでは 0 */
  clipCount?: number;
  /** ふぃたんのペーンを使える。スマホの上の帯の右に「頼む」が載るので、その分を空ける */
  fitan?: boolean;
}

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

const COLLAPSED_KEY = "akashic.nav.collapsed";

/** PC のグループの開閉。端末に覚える。開いているページのあるグループは閉じていても開く */
function useCollapsed(groups: NavGroup[]) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(groups.map((g) => [g.key, !!g.collapsed])),
  );
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "{}") as Record<string, boolean>;
      setCollapsed((c) => ({ ...c, ...saved }));
    } catch {
      // 壊れた値は無視して既定に戻す
    }
  }, []);
  function toggle(key: string) {
    setCollapsed((c) => {
      const next = { ...c, [key]: !c[key] };
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        // プライベートブラウズなどで書けなくても開閉はできる
      }
      return next;
    });
  }
  return { collapsed, toggle };
}

function ClipBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-700 tabular-nums">{count}</span>
  );
}

function SideLink({ item, pathname, clipCount }: { item: NavItem; pathname: string; clipCount: number }) {
  const active = isActive(item, pathname);
  return (
    <NavLink
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-md px-3 py-1.5 text-sm",
        active ? "bg-slate-100 font-medium text-slate-900" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
      )}
    >
      <item.icon size={16} />
      {item.label}
      {item.badge === "clips" && <ClipBadge count={clipCount} />}
    </NavLink>
  );
}

async function signOut(router: ReturnType<typeof useRouter>) {
  const supabase = createClient();
  await supabase.auth.signOut();
  router.push("/login");
  router.refresh();
}

export function Sidebar({ user, clipCount = 0, fitan = false }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const groups = navGroupsFor(user.role);
  const { collapsed, toggle } = useCollapsed(groups);
  const [sheetOpen, setSheetOpen] = useState(false);
  const canCreate = user.role !== "viewer";
  const isAdmin = user.role === "admin";

  // ページ遷移時にメニューのシートを閉じる
  useEffect(() => {
    setSheetOpen(false);
  }, [pathname]);

  const { title, nested, parent } = pageTitleFor(pathname, user.role);
  // 作業台の中は自前の下のタブ (素材 / 本文 / 出典・AI) があるので、全体のタブは隠す
  const hideTabs = /^\/studio\/[^/]+/.test(pathname);

  return (
    <>
      {/* スマホの上のバー: ページ名。詳細ページでは戻る */}
      <header
        className={cn(
          "md:hidden fixed top-0 left-0 right-0 z-40 flex h-[calc(3rem+env(safe-area-inset-top))] items-center gap-1 border-b border-slate-200 bg-white pt-[env(safe-area-inset-top)] pl-[max(0.5rem,env(safe-area-inset-left))]",
          fitan ? "pr-[calc(5.75rem+env(safe-area-inset-right))]" : "pr-[max(1rem,env(safe-area-inset-right))]",
        )}
      >
        {nested ? (
          <button
            type="button"
            onClick={() => (window.history.length > 1 ? router.back() : router.push(parent))}
            aria-label="戻る"
            className="flex h-11 w-11 items-center justify-center rounded-full text-slate-600 active:bg-slate-100"
          >
            <ChevronLeft size={22} />
          </button>
        ) : (
          <img src="/icon-96.jpg" alt="" className="mx-2 w-6 h-6 rounded-md" />
        )}
        <span className="truncate text-base font-bold tracking-tight">{title}</span>
      </header>

      {/* スマホの下のタブ */}
      {!hideTabs && (
        <nav
          aria-label="メイン"
          className="md:hidden fixed bottom-0 inset-x-0 z-40 flex border-t border-slate-200 bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
        >
          <TabLink item={SEARCH_ITEM} pathname={pathname} />
          <TabLink item={groups.find((g) => g.key === "view")!.items[0]} pathname={pathname} />
          {canCreate && <QuickCreateModal variant="tab" />}
          {canCreate && <TabLink item={STUDIO_ITEM} pathname={pathname} />}
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            aria-expanded={sheetOpen}
            className={cn(
              "flex flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[10px]",
              sheetOpen ? "text-indigo-700" : "text-slate-500",
            )}
          >
            <LayoutGrid size={22} />
            メニュー
          </button>
        </nav>
      )}

      {sheetOpen && (
        <MenuSheet
          groups={groups}
          pathname={pathname}
          clipCount={clipCount}
          user={user}
          isAdmin={isAdmin}
          onClose={() => setSheetOpen(false)}
          onSignOut={() => signOut(router)}
        />
      )}

      {/* PC のサイドバー */}
      <aside className="hidden md:flex h-full w-56 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="shrink-0 border-b border-slate-200 px-4 py-3 flex items-center gap-2.5">
          <img src="/icon-96.jpg" alt="" className="w-8 h-8 rounded-md" />
          <div>
            <h1 className="text-sm font-bold tracking-tight leading-tight">Akashic</h1>
            <p className="text-xs text-slate-500 leading-tight">Sekai Nina</p>
          </div>
        </div>
        {canCreate && (
          <div className="shrink-0 px-3 py-2 border-b border-slate-200">
            <QuickCreateModal />
          </div>
        )}
        <nav className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2 py-2">
          {groups.map((group) => {
            const hasActive = group.items.some((item) => isActive(item, pathname));
            const open = !group.label || !collapsed[group.key] || hasActive;
            return (
              <div key={group.key} className={group.label ? "mt-2" : undefined}>
                {group.label && (
                  <button
                    type="button"
                    onClick={() => toggle(group.key)}
                    aria-expanded={open}
                    className="flex w-full items-center justify-between px-3 pt-1 pb-0.5 text-[11px] font-semibold tracking-wide text-slate-400 hover:text-slate-600"
                  >
                    {group.label}
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                )}
                {open && (
                  <div className="space-y-0.5">
                    {group.items.map((item) => (
                      <SideLink key={item.href} item={item} pathname={pathname} clipCount={clipCount} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="shrink-0 border-t border-slate-200 px-4 py-2.5 flex items-center gap-2">
          {user.avatarUrl ? <img src={user.avatarUrl} alt="" className="w-6 h-6 rounded-full" /> : null}
          <p className="flex-1 truncate text-xs font-medium">{user.name}</p>
          {isAdmin && (
            <NavLink
              href={SETTINGS_ITEM.href}
              title="設定"
              aria-label="設定"
              className={cn(
                "rounded p-1",
                isActive(SETTINGS_ITEM, pathname) ? "bg-slate-100 text-slate-900" : "text-slate-500 hover:text-slate-800",
              )}
            >
              <SETTINGS_ITEM.icon size={16} />
            </NavLink>
          )}
          <button
            type="button"
            onClick={() => signOut(router)}
            title="ログアウト"
            aria-label="ログアウト"
            className="rounded p-1 text-slate-500 hover:text-slate-800"
          >
            <LogOut size={16} />
          </button>
        </div>
      </aside>
    </>
  );
}

function TabLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const active = isActive(item, pathname);
  return (
    <NavLink
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[10px]",
        active ? "text-indigo-700 font-medium" : "text-slate-500",
      )}
    >
      <item.icon size={22} />
      {item.label}
    </NavLink>
  );
}

/** スマホの「メニュー」。下から出るシートに、グループごとのタイル */
function MenuSheet({
  groups,
  pathname,
  clipCount,
  user,
  isAdmin,
  onClose,
  onSignOut,
}: {
  groups: NavGroup[];
  pathname: string;
  clipCount: number;
  user: SidebarProps["user"];
  isAdmin: boolean;
  onClose: () => void;
  onSignOut: () => void;
}) {
  // シートを開いている間は Esc で閉じる
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="md:hidden fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="メニュー">
      <div className="absolute inset-0 bg-black/30 touch-none" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 max-h-[calc(100dvh-3rem-env(safe-area-inset-top))] flex flex-col rounded-t-2xl bg-slate-50 shadow-xl menu-sheet-up">
        <div className="flex shrink-0 items-center justify-between px-4 pt-3 pb-1">
          <span className="text-sm font-bold">メニュー</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="flex h-9 w-9 items-center justify-center rounded-full text-slate-500 active:bg-slate-200"
          >
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {groups
            .filter((g) => g.label)
            .map((group) => (
              <section key={group.key} className="mt-2">
                <h2 className="px-1 pb-1.5 text-xs font-semibold text-slate-500">{group.label}</h2>
                <div className="grid grid-cols-5 gap-1.5">
                  {group.items.map((item) => {
                    const active = isActive(item, pathname);
                    return (
                      <NavLink
                        key={item.href}
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        onClick={() => {
                          // 同じページを押したときは遷移が起きないので、ここで閉じる
                          if (active) onClose();
                        }}
                        className={cn(
                          "relative flex h-16 flex-col items-center justify-center gap-1 rounded-xl border px-0.5 text-center text-[10px] leading-tight active:bg-slate-100",
                          active ? "border-indigo-300 bg-indigo-50 text-indigo-800" : "border-slate-200 bg-white text-slate-700",
                        )}
                      >
                        <item.icon size={20} className="text-indigo-600" />
                        {item.label}
                        {item.badge === "clips" && clipCount > 0 && (
                          <span className="absolute right-1 top-1 rounded-full bg-sky-100 px-1 text-[9px] tabular-nums text-sky-700">
                            {clipCount}
                          </span>
                        )}
                      </NavLink>
                    );
                  })}
                </div>
              </section>
            ))}
          <div className="mt-4 flex items-center gap-3 border-t border-slate-200 px-1 pt-3 text-sm">
            {user.avatarUrl ? <img src={user.avatarUrl} alt="" className="w-6 h-6 rounded-full" /> : null}
            <span className="flex-1 truncate text-xs font-medium">{user.name}</span>
            {isAdmin && (
              <NavLink href={SETTINGS_ITEM.href} className="inline-flex items-center gap-1 text-xs text-slate-600">
                <SETTINGS_ITEM.icon size={14} />
                設定
              </NavLink>
            )}
            <button type="button" onClick={onSignOut} className="inline-flex items-center gap-1 text-xs text-slate-600">
              <LogOut size={14} />
              ログアウト
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
