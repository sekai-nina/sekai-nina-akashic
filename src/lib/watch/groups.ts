/**
 * 動画のページ (`/watch`) のまとまりと、素材をどのまとまりに並べるかの判定 (純粋関数)。docs/watch-design.md
 *
 * - 1 本は 1 つのまとまりだけに入る。上から順に当て、最初に当たったものに決まる
 * - 手で付けたまとまりのタグ (素材の画面の「動画のページ」) が、題名からの判定より優先する
 * - トーク・アプリのゲームの動画は、題名やタグが当たっても並べない
 */
import { instaAccountName } from "@/lib/insta/account-names";
import { displaySubtitle, episodeOf, SHOWS } from "@/lib/progress/shows";
import { youtubeId } from "@/lib/video/watch";
import { miniLiveOf } from "./mini-live";
import { teitenOf } from "./teiten";

export type WatchGroupKey = "hinaai" | "madamada" | "hinachan" | "hinanari" | "official" | "tv" | "teiten" | "showroom" | "insta" | "mv" | "bluray" | "tiktok" | "minilive";

export interface WatchGroup {
  key: WatchGroupKey;
  name: string;
  /** 入口の上の並びと、検索の結果に出す短い名前 */
  short: string;
  /** 毎週続く番組。入口の「新しい回」に最新の 1 本を出す */
  weekly?: boolean;
  /** 素材の画面で 1 回押して入れるときに付くタグ。無いまとまりには、手では入れない */
  tag?: string;
  /** 短い動画を分けて出すときの呼び名 */
  clips?: string;
  /** 題に日付が入っている。題の下には、日付の代わりに種類ごとの長さを出す */
  dated?: boolean;
  /** 前編・中編・後編のように上から順に見る。「次」は一覧の下の 1 本 (ほかは、新しい方の 1 本) */
  downward?: boolean;
  /** 「番組」ではなく「ライブ」に出す (入口の `LIVE_HOME` から開く)。見られるのは編集できる人だけ */
  live?: boolean;
  /** 1 行にまとめた動画のそれぞれに「クリップし切った」を付ける (ほかは、行に 1 つ) */
  doneEach?: boolean;
}

/** 「ライブ」の入口 */
export const LIVE_HOME = "/lives";

/** 入口に並べる順。`live` のものは、`/watch` の入口には出ない */
export const WATCH_GROUPS: WatchGroup[] = [
  { key: "hinaai", name: "日向坂で会いましょう", short: "ひなあい", weekly: true },
  { key: "madamada", name: "まだまだ！日向坂で会いましょう", short: "まだまだ！", weekly: true },
  { key: "hinachan", name: "日向坂ちゃんねる", short: "ちゃんねる", weekly: true, clips: "ショート" },
  { key: "hinanari", name: "日向坂になりましょう", short: "ひななり" },
  { key: "official", name: "公式チャンネル", short: "公式", clips: "ショート" },
  { key: "tv", name: "外番組", short: "外番組", tag: "外番組" },
  { key: "teiten", name: "ミーグリの定点", short: "ミーグリの定点", dated: true },
  { key: "showroom", name: "SHOWROOM", short: "SHOWROOM", tag: "SHOWROOM" },
  { key: "insta", name: "インスタライブ", short: "インスタ", tag: "インスタライブ" },
  { key: "mv", name: "MV・メイキング・個人PV", short: "MV・PV", tag: "MV・メイキング・個人PV", clips: "1分ほどの動画" },
  { key: "bluray", name: "Blu-ray", short: "Blu-ray", tag: "BD", downward: true },
  { key: "tiktok", name: "TikTok", short: "TikTok" },
  { key: "minilive", name: "ミニライブ", short: "ミニライブ", live: true, doneEach: true },
];

const BY_KEY = new Map<string, WatchGroup>(WATCH_GROUPS.map((g) => [g.key, g]));
export const watchGroup = (key: string): WatchGroup | undefined => BY_KEY.get(key);
/** 「番組」ではなく「ライブ」に出す動画か */
export const isLiveVideo = (v: { group: WatchGroupKey }): boolean => !!watchGroup(v.group)?.live;

/** 手で入れられるまとまり */
export const TAGGED_GROUPS = WATCH_GROUPS.filter((g): g is WatchGroup & { tag: string } => !!g.tag);

/** bot がチャンネルの動画に付ける、出典の名前 = タグの名前 */
export const CHANNELS: Record<string, WatchGroupKey> = { 日向坂ちゃんねる: "hinachan", 日向坂46公式チャンネル: "official" };
/** 公式サイトのブログ・お知らせに載った動画の、出典の名前 */
export const SITE_PUBLISHER = "日向坂46公式";
/** 公式の TikTok の、出典の名前 (`tiktok-watch` bot が付ける) */
export const TIKTOK = "TikTok";
/** 動画のページに出さない素材の、出典の名前とタグ */
const NEVER = new Set(["トーク", "ひなこい", "UNI'S ON AIR"]);
/** トークの出典。名前の後ろに語が付くことがある (`seed-coverage.ts` と同じ前方一致) */
const isTalk = (s: WatchSource) => !!s.publisher?.trim().startsWith("Talk (Sony Music)") || !!(s.metadata as { talk_message_id?: unknown } | null | undefined)?.talk_message_id;

/**
 * Instagram の動画は、題がどれも「<アカウント> video <日時>」なので、長さで配信と投稿を分ける。
 * 2026-12-31 の本番 222 本では、投稿・リールの最長が 2 分 19 秒、配信の最短が 17 分 58 秒で、間に 1 本も無い
 */
export const LIVE_MIN_SEC = 300;
/** MV・メイキングのうち、これより短いものは「1分ほどの動画」に分ける */
export const MV_CLIP_MAX_SEC = 90;

export interface WatchSource {
  url: string | null;
  publisher: string | null;
  metadata?: unknown;
}

/** 判定に要る素材の中身 */
export interface WatchAsset {
  title: string;
  canonicalDate?: Date | null;
  durationSec: number | null;
  storageKey: string | null;
  tags: string[];
  sources: WatchSource[];
  /** 坂井新奈が出ている・言及がある。TikTok は、そうでないものを並べない */
  nina: boolean;
}

export interface Placed {
  group: WatchGroupKey;
  /** 画面に出す題 (データの題は変えない) */
  title: string;
  /** 回の番号 */
  no: number | null;
  /** 盤の名前 (「お願いバッハ！ TYPE-C」)。題から分けて、長い題を読めるようにする */
  disc: string | null;
  /** ショート・1 分ほどの動画 */
  clip: boolean;
  /** 手で付けたタグで決まった */
  byTag: boolean;
}

const INSTA_TITLE = /^([\w.]+) video \d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** 配信の題。機械的な名前は「誰の」が分かる名前に直す */
function liveTitle(title: string): string {
  const handle = title.match(INSTA_TITLE)?.[1];
  if (handle) return `${instaAccountName(handle)}のインスタライブ`;
  return /^insta_nitan_\d{8}$/.test(title) ? "インスタライブ（坂井新奈）" : title;
}

function titleIn(group: WatchGroupKey, title: string): { title: string; disc: string | null } {
  if (group === "insta") return { title: liveTitle(title), disc: null };
  const disc = title.match(/^(.+?) Blu-ray ?(DISC\d+)?「(.+)」$/);
  if (disc) return disc[2] ? { title: `${disc[1]} ${disc[3]}`, disc: disc[2] } : { title: disc[3], disc: disc[1] };
  // Drive に写した YouTube の動画の、末尾の `[動画の番号]`
  return { title: title.replace(/\s*\[[\w-]{11}\]$/, ""), disc: null };
}

export const youtubeOf = (sources: WatchSource[]): string | null => sources.map((s) => youtubeId(s.url)).find((id) => id) ?? null;

const publishersOf = (a: Pick<WatchAsset, "sources">) => new Set(a.sources.map((s) => s.publisher?.trim() ?? ""));

/** タグを付けても並べない素材 (トーク・アプリのゲーム) */
export const isNeverListed = (a: Pick<WatchAsset, "tags" | "sources">): boolean => a.sources.some(isTalk) || [...a.tags, ...publishersOf(a)].some((name) => NEVER.has(name));

/** 並べるまとまり。どれにも当たらなければ null */
export function placeVideo(a: WatchAsset): Placed | null {
  if (isNeverListed(a)) return null;
  const publishers = publishersOf(a);
  const title = a.title.trim();
  const put = (group: WatchGroupKey, more: Partial<Placed> = {}): Placed => ({
    group,
    ...titleIn(group, title),
    no: null,
    clip: group === "mv" && a.durationSec !== null && a.durationSec < MV_CLIP_MAX_SEC,
    byTag: false,
    ...more,
  });

  const tagged = TAGGED_GROUPS.find((g) => g.key !== "bluray" && a.tags.includes(g.tag));
  if (tagged) return put(tagged.key, { byTag: true });
  // 個人 PV の盤は、ライブの盤と分けて MV の側に置く
  if (a.tags.includes("BD")) return title.includes("個人PV") ? put("mv") : put("bluray", { byTag: true });

  for (const show of Object.values(SHOWS)) {
    const no = episodeOf(show, title);
    if (no !== null) return put(show.key, { no, title: displaySubtitle(title) });
  }

  // 題に「MUSIC VIDEO」「SHOWROOM」が入ることがあるので、先に決める
  if (publishers.has(TIKTOK)) return a.nina ? put("tiktok") : null;

  const channel = Object.keys(CHANNELS).find((name) => publishers.has(name) || a.tags.includes(name));
  const making = title.includes("メイキング") && publishers.has(SITE_PUBLISHER);
  // 公式チャンネルにもある MV は、MV の側にだけ出す
  if (/^日向坂46.*MUSIC VIDEO/.test(title) || title === "個人PV" || making) return put("mv");
  if (channel && youtubeOf(a.sources)) return put(CHANNELS[channel], { clip: a.sources.some((s) => /\/shorts\//.test(s.url ?? "")) });
  // ミーグリの定点より先に見る。画面の題は、登録してあるライブの名前になる (`watch-videos.ts`)
  if (miniLiveOf(title, a.canonicalDate, a.tags)) return put("minilive");
  const teiten = teitenOf(title, a.canonicalDate);
  if (teiten) return put("teiten", { title: teiten.title });
  if (title.includes("SHOWROOM")) return put("showroom");
  if ((INSTA_TITLE.test(title) || /^insta_nitan_|インスタライブ|Instagram Live/.test(title)) && (a.durationSec ?? 0) >= LIVE_MIN_SEC) return put("insta");
  return null;
}

/**
 * まとまりを選び直すときに、付けるタグと外すタグ。BD は盤そのものの印でもあるので、ほかへ移すときは残す
 * (ほかのタグが優先する)。`key` が null なら、並びを決めているタグを外す
 */
export function tagChange(tags: string[], key: WatchGroupKey | null): { add: string | null; remove: string[] } {
  const now = TAGGED_GROUPS.filter((g) => tags.includes(g.tag));
  const others = now.filter((g) => g.key !== "bluray");
  if (key === null) return { add: null, remove: (others.length > 0 ? others : now).map((g) => g.tag) };
  const tag = TAGGED_GROUPS.find((g) => g.key === key)?.tag;
  if (!tag) return { add: null, remove: [] };
  return { add: tags.includes(tag) ? null : tag, remove: others.filter((g) => g.key !== key).map((g) => g.tag) };
}
