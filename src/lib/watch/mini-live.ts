/**
 * ミニライブの全編の映像 (純粋関数)。docs/watch-design.md「ミニライブ」
 *
 * ミーグリの定点 (`teiten.ts`) とは別のもの。「ふつうの映像」「定点カメラ」「解説付き」を、1 つのミニライブにまとめて「ライブ」に出す。
 * どちらなのかは、日付ではなく題で決める (ミーグリと同じ日に配信されることがある)
 */
import { toJstDateOnly } from "@/lib/utils";
import { dayOf, MINI_LIVE } from "./teiten";

export type MiniLiveCut = "full" | "fixed" | "commentary";
/** 並べる順 */
export const MINI_LIVE_CUTS: Record<MiniLiveCut, string> = { full: "ふつうの映像", fixed: "定点カメラ", commentary: "解説付き" };
/** 題の中の言葉。PGroonga の `&@` で候補を引くのに使う */
export const MINI_LIVE_WORDS = ["ミニライブ", "Mini Live", "minilive", "mini_live"];
/** ライブの録画に付いているタグ。宣伝や切り抜きと分けるのに使う */
const LIVE_TAG = "ライブ";

export interface MiniLive {
  cut: MiniLiveCut;
  /** 何枚目のシングルか。題に無ければ null */
  single: number | null;
  /** 題の日付。題に無いものはデータの日付 (JST)。定点と解説付きは、本番の 1〜3 週間あとの配信日 */
  date: string | null;
}

const singleOf = (text: string): number | null => Number(text.normalize("NFKC").match(/(\d+)(?:st|nd|rd|th|单|枚目)/)?.[1]) || null;

/** ミニライブの全編の映像でなければ null */
export function miniLiveOf(rawTitle: string, canonicalDate: Date | null = null, tags: string[] = []): MiniLive | null {
  // Mac から入れたファイルの名前は「ブ」が 2 文字に分かれていることがある
  const title = rawTitle.normalize("NFKC").trim();
  if (!MINI_LIVE.test(title)) return null;
  const made = { single: singleOf(title), date: dayOf(title) ?? toJstDateOnly(canonicalDate) };
  if (/解説(付|つき|配信)|commentary/i.test(title)) return { cut: "commentary", ...made };
  // 見どころの解説など、全編でないもの
  if (title.includes("解説")) return null;
  if (/定点|teiten|fixed_?cam/i.test(title)) return { cut: "fixed", ...made };
  return tags.includes(LIVE_TAG) && (made.single !== null || /^minilive_20\d{6}$/.test(title)) ? { cut: "full", ...made } : null;
}

/** 登録してあるミニライブ (`Live`) */
export interface MiniLiveRecord {
  id: string;
  name: string;
  /** 本番の日 */
  date: string | null;
}

/** 番号の無い映像を、何日前までのミニライブのものとみなすか (定点と解説付きの配信は、これまで 7〜21 日あと) */
const WITHIN_DAYS = 31;

/** 映像がどのライブのものか。題の番号で決め、番号の無いものだけ、その日までの一番近いミニライブにする */
export function liveOfMini(m: MiniLive, lives: readonly MiniLiveRecord[]): MiniLiveRecord | null {
  if (m.single !== null) return lives.find((l) => singleOf(l.name) === m.single) ?? null;
  if (!m.date) return null;
  const ago = (l: MiniLiveRecord) => (l.date ? (Date.parse(m.date!) - Date.parse(l.date)) / 86_400_000 : -1);
  return lives.filter((l) => ago(l) >= 0 && ago(l) <= WITHIN_DAYS).sort((a, b) => ago(a) - ago(b))[0] ?? null;
}

/** ライブの登録がまだ無いときの題 */
export const miniLiveTitle = (m: MiniLive): string => (m.single !== null ? `${m.single}枚目シングルのミニライブ` : "ミニライブ");
