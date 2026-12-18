/**
 * メニューの定義 (docs/sidebar-nav-design.md)。PC のサイドバーとスマホの下のタブ・メニューのシートが同じものを読む。
 *
 * - グループは仕事で分ける (記事をつくる / サイトに出す / 見る / 整える / 集める / 分析・運用)
 * - viewer (読むだけ) には「見る」と「サイトに出す」だけを出す。member は設定以外すべて、admin は設定も
 * - 並びはグループの中もよく使う順 (2026-11〜12 の本番の開かれた回数)
 */
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Archive,
  BarChart3,
  CalendarHeart,
  Clapperboard,
  Grid3x3,
  Hammer,
  Image,
  Inbox,
  LayoutDashboard,
  Lightbulb,
  ListMusic,
  MapPin,
  Megaphone,
  MessageCircle,
  MessageCircleQuestion,
  Music,
  Network,
  Radar,
  ScanFace,
  Scissors,
  Search,
  Settings,
  Sparkles,
  Tag,
  Twitter,
} from "lucide-react";
import { COVERAGE_LABELS } from "@/lib/utils";
import { SCENE_LABELS } from "@/lib/video-scenes/labels";

export type NavRole = "admin" | "member" | "viewer";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** href 以外にこの項目を「開いている」とみなすパスの頭 (作業台の一覧のタブなど) */
  also?: string[];
  /** 件数のバッジを出す項目 */
  badge?: "clips";
}

export interface NavGroup {
  key: string;
  /** 空なら見出しを出さない (上に固定する項目) */
  label: string;
  items: NavItem[];
  /** 既定で閉じる (PC)。開いているページがあるグループは閉じていても開く */
  collapsed?: boolean;
  /** viewer にも見せる */
  viewer?: boolean;
}

export const STUDIO_ITEM: NavItem = {
  href: "/studio",
  label: "作業台",
  icon: Hammer,
  // 作業台の一覧のタブ (企画 | 記事 | 進捗) と、作業台へ転送する旧 /dossiers
  also: ["/articles", "/progress", "/quotes", "/dossiers"],
};

export const SEARCH_ITEM: NavItem = { href: "/search", label: "検索", icon: Search };

export const NAV_GROUPS: NavGroup[] = [
  { key: "pinned", label: "", items: [SEARCH_ITEM, STUDIO_ITEM] },
  {
    key: "make",
    label: "記事をつくる",
    items: [
      { href: "/clips", label: "クリップ", icon: Scissors, badge: "clips" },
      { href: "/meetgreets", label: "ミーグリ", icon: Sparkles },
      { href: "/lives", label: "ライブ", icon: Music },
    ],
  },
  {
    key: "site",
    label: "サイトに出す",
    viewer: true,
    items: [
      { href: "/discoveries", label: "今日の発見", icon: Lightbulb },
      { href: "/announcements", label: "お知らせ", icon: Megaphone },
      { href: "/anniversaries", label: "記念日", icon: CalendarHeart },
      { href: "/places", label: "聖地マップ", icon: MapPin },
      { href: "/ai-questions", label: "案内AI", icon: MessageCircleQuestion },
    ],
  },
  {
    key: "view",
    label: "見る",
    viewer: true,
    items: [
      { href: "/gallery", label: "ギャラリー", icon: Image },
      { href: "/video-scenes", label: SCENE_LABELS.title, icon: Clapperboard },
      { href: "/assets", label: "アセット", icon: Archive },
    ],
  },
  {
    key: "tidy",
    label: "整える",
    items: [
      { href: "/faces", label: "顔の確認", icon: ScanFace },
      { href: "/inbox", label: "Inbox", icon: Inbox },
      { href: "/entities", label: "エンティティ", icon: Tag },
      { href: "/songs", label: "曲", icon: ListMusic },
      { href: "/testimonials", label: "口コミ", icon: MessageCircle },
    ],
  },
  {
    key: "collect",
    label: "集める",
    collapsed: true,
    items: [
      { href: "/repo", label: "レポ収集", icon: Twitter },
      { href: "/mentions", label: "X 言及監視", icon: Radar },
      { href: "/coverage", label: COVERAGE_LABELS.title, icon: Grid3x3 },
    ],
  },
  {
    key: "ops",
    label: "分析・運用",
    collapsed: true,
    items: [
      { href: "/dashboard", label: "ダッシュボード", icon: LayoutDashboard },
      { href: "/analysis", label: "テキスト分析", icon: BarChart3 },
      { href: "/graph", label: "グラフ", icon: Network },
      { href: "/status", label: "ステータス", icon: Activity },
    ],
  },
];

/** 設定 (admin だけ)。ユーザー・招待・コスト・案内AIの運転・プロンプトなどの一覧 (`/admin`) */
export const SETTINGS_ITEM: NavItem = { href: "/admin", label: "設定", icon: Settings, also: ["/costs"] };

/** その役割に見せるグループ。viewer は「見る」「サイトに出す」と検索だけ */
export function navGroupsFor(role: string): NavGroup[] {
  if (role !== "viewer") return NAV_GROUPS;
  return NAV_GROUPS.flatMap((g) => {
    if (g.key === "pinned") return [{ ...g, items: [SEARCH_ITEM] }];
    return g.viewer ? [g] : [];
  });
}

export function isActive(item: NavItem, pathname: string): boolean {
  return [item.href, ...(item.also ?? [])].some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** スマホの上のバーに出すページ名と、一覧より深いページ (詳細。左に「戻る」を出す) か */
export function pageTitleFor(pathname: string, role: string): { title: string; nested: boolean } {
  const items = [...navGroupsFor(role).flatMap((g) => g.items), SETTINGS_ITEM];
  for (const item of items) {
    const prefix = [item.href, ...(item.also ?? [])].find((p) => pathname === p || pathname.startsWith(`${p}/`));
    if (!prefix) continue;
    // 記事化の進捗はタブがすべてパスの下にあるので、深くても一覧として扱う
    const nested = pathname !== prefix && prefix !== "/progress";
    return { title: item.label, nested };
  }
  return { title: "Akashic", nested: false };
}
