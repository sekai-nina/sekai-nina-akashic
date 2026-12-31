"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { forgetAll } from "@/lib/scroll-memory";
import { createClient } from "@/lib/supabase/client";
import { useState, useEffect, useRef, type ComponentProps } from "react";
import { ChevronDown, ChevronLeft, LogOut } from "lucide-react";
import { QuickCreateModal } from "@/components/quick-create-modal";
import {
  BAR_ITEMS,
  GALLERY_ITEM,
  SEARCH_ITEM,
  SETTINGS_ITEM,
  STUDIO_ITEM,
  LOOK_BACK_ITEM,
  isActive,
  navGroupsFor,
  pageTitleFor,
  type NavItem,
} from "@/lib/nav";
import { cn } from "@/lib/utils";
import { usePageBack } from "@/components/use-page-back";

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

/** 件数の印。サイトの「記事」の未読と同じ形 */
function ClipBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return <span className="site-count">{count}</span>;
}

async function signOut(router: ReturnType<typeof useRouter>) {
  const supabase = createClient();
  await supabase.auth.signOut();
  forgetAll();
  router.push("/login");
  router.refresh();
}

/**
 * 公開サイトの SiteHeader と同じ上のメニュー。PC は主なページを横に並べ、残りは「すべてのページ」を押すと全部見える。
 * スマホは同じ中身を「メニュー」で開き、よく使う 5 つは下のタブに置く
 */
export function Sidebar({ user, clipCount = 0, fitan = false }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const groups = navGroupsFor(user.role).filter((g) => g.label);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const canCreate = user.role !== "viewer";
  const isAdmin = user.role === "admin";

  useEffect(() => setOpen(false), [pathname]);
  // Esc・外を押すと閉じる (サイトの I3)。Esc のときは、開いたボタンにフォーカスを戻す
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      openerRef.current?.focus();
    };
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  const { title, nested, parent } = pageTitleFor(pathname, user.role);
  const goBack = usePageBack(parent, user.role);
  // 作業台の中 (素材 / 本文 / 出典・AI) と、ブログ・トークを読む画面 (前へ / 次へ) は自前の下の帯があるので、全体のタブは隠す
  const hideTabs = /^\/(studio\/[^/]+|look-back\/(blog|talk)\/read$)/.test(pathname);
  const bar = BAR_ITEMS.filter((i) => canCreate || (i !== STUDIO_ITEM && i.badge !== "clips"));
  const inBar = [SEARCH_ITEM, ...bar].some((i) => isActive(i, pathname));

  return (
    <>
      <header ref={ref} className="site-header" data-open={open || undefined}>
        <nav aria-label="メニュー" className="site-nav">
          {nested && (
            <button
              type="button"
              onClick={goBack}
              aria-label="戻る"
              className="site-back md:hidden"
            >
              <ChevronLeft size={22} strokeWidth={1.8} />
            </button>
          )}
          {/* アイコンはどの画面でも同じ所に置く。下の階層のスマホだけ、文字を今いる所の名前に替える */}
          <NavLink href="/search" className="site-brand" aria-label="Akashic 検索へ">
            <img src="/icon-96.jpg" alt="" width={36} height={36} />
            <span className={nested ? "max-md:hidden" : undefined}>Akashic</span>
          </NavLink>
          {nested && <span className="site-here md:hidden">{title}</span>}
          <ul className="site-bar">
            {bar.map((item) => (
              <li key={item.href}>
                <BarLink item={item} pathname={pathname} clipCount={clipCount} />
              </li>
            ))}
            <li>
              <BarLink item={SEARCH_ITEM} pathname={pathname} clipCount={0} icon />
            </li>
          </ul>
          <button
            ref={openerRef}
            type="button"
            aria-expanded={open}
            aria-current={!inBar ? "true" : undefined}
            onClick={() => setOpen((o) => !o)}
            className={cn("site-item", fitan && "max-md:mr-12")}
          >
            <span className="name max-md:hidden">すべてのページ</span>
            <span className="md:hidden">{open ? "閉じる" : "メニュー"}</span>
            <ChevronDown size={14} strokeWidth={2} className={open ? "rotate-180" : undefined} />
          </button>
          {canCreate && (
            <span className="max-md:hidden">
              <QuickCreateModal variant="bar" />
            </span>
          )}
        </nav>
        {open && (
          <div className="site-panel">
            <div className="site-groups">
              {groups.map((group) => (
                <div key={group.key}>
                  <p className="label">{group.label}</p>
                  <ul>
                    {group.items.map((item) => (
                      <li key={item.href}>
                        <NavLink
                          href={item.href}
                          aria-current={isActive(item, pathname) ? "page" : undefined}
                          onClick={() => setOpen(false)}
                          className="site-entry"
                        >
                          <item.icon size={20} strokeWidth={1.6} />
                          <span className="name">{item.label}</span>
                          {item.badge === "clips" && <ClipBadge count={clipCount} />}
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <div className="site-foot">
              <span className="meta">{user.name}</span>
              {isAdmin && (
                <NavLink href={SETTINGS_ITEM.href} className="site-entry">
                  <SETTINGS_ITEM.icon size={18} strokeWidth={1.6} />
                  設定
                </NavLink>
              )}
              <button type="button" onClick={() => signOut(router)} className="site-entry">
                <LogOut size={18} strokeWidth={1.6} />
                ログアウト
              </button>
            </div>
          </div>
        )}
      </header>

      {/* スマホの下のタブ */}
      {!hideTabs && !open && (
        <nav aria-label="メイン" className="site-tabs md:hidden">
          <TabLink item={SEARCH_ITEM} pathname={pathname} />
          <TabLink item={GALLERY_ITEM} pathname={pathname} />
          <TabLink item={LOOK_BACK_ITEM} pathname={pathname} />
          {canCreate && <TabLink item={STUDIO_ITEM} pathname={pathname} />}
          {canCreate && <QuickCreateModal variant="tab" />}
        </nav>
      )}
    </>
  );
}

function BarLink({ item, pathname, clipCount, icon }: { item: NavItem; pathname: string; clipCount: number; icon?: boolean }) {
  return (
    <NavLink href={item.href} aria-current={isActive(item, pathname) ? "page" : undefined} className="site-item">
      {icon && <item.icon size={20} strokeWidth={1.8} />}
      <span className="name">{item.label}</span>
      {item.badge === "clips" && <ClipBadge count={clipCount} />}
    </NavLink>
  );
}

function TabLink({ item, pathname }: { item: NavItem; pathname: string }) {
  return (
    <NavLink href={item.href} aria-current={isActive(item, pathname) ? "page" : undefined} className="site-tab">
      <item.icon size={22} strokeWidth={1.6} />
      <span className="name">{item.label}</span>
    </NavLink>
  );
}
