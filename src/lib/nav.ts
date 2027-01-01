/**
 * メニューの定義 (docs/sidebar-nav-design.md)。PC・スマホの上のメニューとスマホの下のタブが同じものを読む。
 *
 * - グループは仕事で分ける (記事をつくる / サイトに出す / 見る / 整える / 集める / 分析・運用)
 * - viewer (読むだけ) には「見る」と「サイトに出す」だけを出す。member は設定以外すべて、admin は設定も
 * - 並びはグループの中もよく使う順 (2026-11〜12 の本番の開かれた回数)
 */
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Archive,
  BookOpen,
  BookOpenText,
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

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** href 以外にこの項目を「開いている」とみなすパスの頭 (作業台の一覧のタブなど) */
  also?: string[];
  /** href の下が 2 つの項目に分かれるとき、この項目を「開いている」とみなすパス */
  match?: RegExp;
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
}

export const STUDIO_ITEM: NavItem = {
  href: "/studio",
  label: "作業台",
  icon: Hammer,
  // 作業台の一覧のタブ (企画 | 記事 | 記事化) と、作業台へ転送する旧 /dossiers
  also: ["/articles", "/progress", "/quotes", "/dossiers"],
};

export const SEARCH_ITEM: NavItem = { href: "/search", label: "検索", icon: Search };

export const GALLERY_ITEM: NavItem = { href: "/gallery", label: "ギャラリー", icon: Image };

/**
 * 見返す画面 (docs/look-back-design.md)。続き | ブログ | トーク | 番組 (`/watch`) | ライブ (`/lives` と `/lives/[id]/watch`) | ほか のタブ。
 * ライブの記事作りの一覧と準備画面は「記事をつくる」の「ライブの記事」
 */
export const LOOK_BACK_ITEM: NavItem = {
  href: "/look-back",
  label: "見返す",
  icon: BookOpenText,
  also: ["/look-back/blog", "/look-back/talk", "/look-back/more", "/watch", "/lives"],
  match: /^\/(look-back(\/|$)|watch(\/|$)|lives(\/[^/]+\/watch)?$)/,
};

/** 上の段にいつも出す主なページ。検索と「すべてのページ」を入れて 7 つまで (公開サイトの DESIGN.md I1) */
export const BAR_ITEMS: NavItem[] = [
  STUDIO_ITEM,
  { href: "/clips", label: "クリップ", icon: Scissors, badge: "clips" },
  GALLERY_ITEM,
  LOOK_BACK_ITEM,
  { href: "/discoveries", label: "今日の発見", icon: Lightbulb },
];

export const NAV_GROUPS: NavGroup[] = [
  { key: "pinned", label: "", items: [SEARCH_ITEM, STUDIO_ITEM] },
  {
    key: "make",
    label: "記事をつくる",
    items: [
      { href: "/clips", label: "クリップ", icon: Scissors, badge: "clips" },
      { href: "/meetgreets", label: "ミーグリ", icon: Sparkles },
      { href: "/lives/work", label: "ライブの記事", icon: Music, match: /^\/lives\/(?![^/]+\/watch$)/ },
    ],
  },
  {
    key: "site",
    label: "サイトに出す",
    items: [
      { href: "/discoveries", label: "今日の発見", icon: Lightbulb },
      { href: "/dictionary", label: "辞典", icon: BookOpen },
      { href: "/announcements", label: "お知らせ", icon: Megaphone },
      { href: "/anniversaries", label: "記念日", icon: CalendarHeart },
      { href: "/places", label: "聖地マップ", icon: MapPin },
      { href: "/ai-questions", label: "案内AI", icon: MessageCircleQuestion },
    ],
  },
  {
    key: "view",
    label: "見る",
    items: [
      GALLERY_ITEM,
      LOOK_BACK_ITEM,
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
  // viewer の主な仕事は見ることなので「見る」を先に
  const byKey = (key: string) => NAV_GROUPS.find((g) => g.key === key)!;
  return [{ ...byKey("pinned"), items: [SEARCH_ITEM] }, byKey("view"), byKey("site")];
}

export function isActive(item: NavItem, pathname: string): boolean {
  return prefixOf(item, pathname) !== undefined;
}

/** この項目を開いているなら、その一覧のパス */
function prefixOf(item: NavItem, pathname: string): string | undefined {
  if (item.match && !item.match.test(pathname)) return undefined;
  // 一覧どうしが入れ子になるもの (`/look-back` と `/look-back/blog`) は、深い方の一覧
  const list = [item.href, ...(item.also ?? [])].filter((p) => pathname === p || pathname.startsWith(`${p}/`)).sort((a, b) => b.length - a.length)[0];
  // match で当たったのに一覧の下に無いパス (`/lives/[id]` は「ライブの記事」= `/lives/work`) は、その項目の一覧へ戻る
  return list ?? (item.match ? item.href : undefined);
}

/** スマホの上のバーに出すページ名と、一覧より深いページ (詳細。左に「戻る」を出す) か */
/** parent は「戻る」で履歴が無いとき (URL を直接開いたとき) に行く一覧 */
export function pageTitleFor(pathname: string, role: string): { title: string; nested: boolean; parent: string } {
  // メニューに出さない画面 (viewer の記事・エンティティなど) も、リンクからは開ける。「戻る」が無くならないよう全部から探す
  const items = [...navGroupsFor(role), ...NAV_GROUPS].flatMap((g) => g.items).concat(SETTINGS_ITEM);
  for (const item of items) {
    const prefix = prefixOf(item, pathname);
    if (!prefix) continue;
    // 「記事化」はタブがすべてパスの下にあるので、深くても一覧として扱う
    const nested = pathname !== prefix && prefix !== "/progress";
    return { title: item.label, nested, parent: prefix };
  }
  return { title: "Akashic", nested: false, parent: "/search" };
}
