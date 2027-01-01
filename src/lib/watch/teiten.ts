/**
 * ミーグリの定点カメラの動画 (純粋関数)。docs/watch-design.md「ミーグリの定点」。ミニライブの定点は `mini-live.ts`
 *
 * 題はファイル名のまま (`nitan_teiten_20261018`・`teiten_20261018`) なので、日付と種類を題から読む。
 * 同じ日の「にぃたんの所だけ」と「全体」は `key` が同じで、一覧では 1 行になり、「クリップし切った」も 1 つ
 */
import { toJstDateOnly } from "@/lib/utils";

export type TeitenCut = "nina" | "whole";
export const TEITEN_CUTS: Record<TeitenCut, string> = { nina: "にぃたんの所だけ", whole: "全体" };

export interface Teiten {
  /** 同じ日の 2 本をまとめるキー。印の置き場所にもなる */
  key: string;
  /** JST の YYYY-MM-DD */
  date: string;
  cut: TeitenCut;
  title: string;
}

const KEY = "teiten:";
/** 題がミニライブのもの。ミーグリの定点と分けるのに、`mini-live.ts` でも同じものを使う */
export const MINI_LIVE = /ミニライブ|mini[ _]?live/i;
export const isTeitenKey = (key: string): boolean => key.startsWith(KEY);
/** 題の中の、定点らしい言葉。PGroonga の `&@` で候補を引くのに使う */
export const TEITEN_WORDS = ["teiten", "定点", "nitan20", "niitan20"];

/** 20261018・2026-10-18・261018 → 2026-10-18。日付として無いものは null */
export function dayOf(title: string): string | null {
  const m = title.match(/(?<!\d)(20\d{2})-?(\d{2})-?(\d{2})(?!\d)/) ?? title.match(/(?<!\d)(\d{2})(\d{2})(\d{2})(?!\d)/);
  if (!m) return null;
  const day = `${m[1].length === 2 ? `20${m[1]}` : m[1]}-${m[2]}-${m[3]}`;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day) ? day : null;
}

/** 定点の動画でなければ (日付の読めないものも) null。日付は題の数字を使い、題に無いものだけデータの日付 */
export function teitenOf(rawTitle: string, canonicalDate: Date | null = null): Teiten | null {
  const title = rawTitle.trim();
  const made = (date: string | null, cut: TeitenCut): Teiten | null => {
    if (!date) return null;
    const [y, m, d] = date.split("-").map(Number);
    return { key: `${KEY}${date}`, date, cut, title: `${y}年${m}月${d}日 ミーグリの定点` };
  };
  const file = title.match(/^(?:(nitan)_)?teiten(?:_(nina))?_?20\d{6}$/);
  if (file) return made(dayOf(title), file[1] || file[2] ? "nina" : "whole");
  if (/^ni+tan20\d{6}$/.test(title)) return made(dayOf(title), "nina");
  if (!title.includes("定点") || MINI_LIVE.test(title)) return null;
  // シングルの期間だけが題にあるもの。中身は「にぃたんの所だけ」(Drive のファイル名で 2027-01-01 に確認)
  if (/期間のミーグリの?定点カメラ$/.test(title)) return made(toJstDateOnly(canonicalDate), "nina");
  return /^日向坂46定点/.test(title) ? made(dayOf(title), "whole") : null;
}

/**
 * 印 (クリップし切った) の置き場所。定点でなければ null。
 * 「定点」と題にあるミニライブは日ごとに 1 つで、`/watch/teiten` に並んでいたときのキーのまま変えない (変えると、付けた印が外れる)
 */
export function teitenMarkKey(title: string, canonicalDate: Date | null = null): string | null {
  const teiten = teitenOf(title, canonicalDate);
  if (teiten) return teiten.key;
  const day = title.includes("定点") && MINI_LIVE.test(title) ? (dayOf(title) ?? toJstDateOnly(canonicalDate)) : null;
  return day && `${KEY}${day}:live`;
}
