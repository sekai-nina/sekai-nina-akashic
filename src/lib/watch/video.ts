/** 動画のページ (`/watch`) の 1 本と、画面に出す文字 (純粋関数)。並べる中身は `src/lib/domain/watch-videos.ts` */
import { formatTime } from "@/lib/video/watch";
import { LIVE_HOME, watchGroup, type WatchGroupKey } from "./groups";

export interface WatchVideo {
  /** 素材の番号 */
  id: string;
  group: WatchGroupKey;
  title: string;
  no: number | null;
  /** 放送・公開の日 (JST の YYYY-MM-DD)。分からないものは null */
  date: string | null;
  /** 配信の時刻 (JST の HH:mm) */
  time: string | null;
  sec: number | null;
  /** 盤の名前 (Blu-ray) */
  disc: string | null;
  thumb: string | null;
  yt: string | null;
  drive: string | null;
  /** この画面で何を使って再生するか。`file` は R2 の再生用コピー。非公開になって手元の写しも無いものは null */
  by: "youtube" | "file" | "drive" | null;
  /** YouTube でも見られるが、手元に保存した版を流す (`pnpm cli:watch-marks --saved`) */
  saved?: true;
  /** ショート・1 分ほどの動画 */
  clip: boolean;
  /** 同じ動画なので並べなかった素材の番号 */
  same?: string[];
  /** ミニライブの映像の、登録してあるライブの番号。まだ登録が無ければ無い */
  live?: string;
  /** 1 行にまとめた中での呼び名 (ミーグリの定点の「にぃたんの所だけ」「全体」、ミニライブの「ふつうの映像」「定点カメラ」「解説付き」) */
  cut?: string;
  /** 1 行にまとめた、同じ日・同じライブの別の映像。時刻がずれるので、クリップと続きは 1 本ごと */
  others?: WatchVideo[];
}

/** 1 行に入っている動画の全部。1 つ目が、最初に流すもの */
export const versionsOf = <T extends { others?: T[] }>(v: T): T[] => [v, ...(v.others ?? [])];

/** 素材の番号から 1 本を探す。1 行にまとめた中の 2 本目や、並べなかった同じ動画でも見つかる */
export const findVideo = (videos: WatchVideo[], id: string): WatchVideo | undefined => videos.flatMap(versionsOf).find((v) => v.id === id || v.same?.includes(id));

export const videoTitle = (v: Pick<WatchVideo, "no" | "title">): string => (v.no !== null ? `#${v.no} ${v.title}` : v.title);

/** 12/28。今年でなければ 2025/12/28 */
export function dayText(date: string, thisYear: string): string {
  const [y, m, d] = date.split("-");
  return `${y === thisYear ? "" : `${y}/`}${Number(m)}/${Number(d)}`;
}

/** 呼び名と長さが、行の折り返しで離れないように */
const NBSP = String.fromCharCode(160);

/** 題の下の 1 行: 番組・日付・長さ */
export function metaText(v: WatchVideo, thisYear: string, withGroup = false): string {
  const group = watchGroup(v.group)!;
  return [
    withGroup && group.short,
    !group.dated && v.date && dayText(v.date, thisYear) + (v.time ? ` ${v.time}` : ""),
    ...versionsOf(v).map((x) => [x.cut, x.sec && formatTime(x.sec)].filter(Boolean).join(NBSP)),
    v.disc,
    !v.by && "YouTube で非公開",
  ]
    .filter(Boolean)
    .join("　");
}

/** `via` は絞り込み (`videoQuery`)。続きの並びもそのまま送れる */
export const videoHref = (v: Pick<WatchVideo, "group" | "id">, via = ""): string => `/watch/${v.group}/${v.id}${via ? `?${via}` : ""}`;
export const groupHref = (key: WatchGroupKey, clip = false, via = ""): string => {
  if (watchGroup(key)!.live) return LIVE_HOME;
  const q = [clip && "clip=1", via].filter(Boolean).join("&");
  return `/watch/${key}${q ? `?${q}` : ""}`;
};
/** 素材の番号と時刻だけから開く。番組・ライブのどの画面かは、開いたときに決まる */
export const momentHref = (assetId: string, sec: number): string => `/watch/open?id=${encodeURIComponent(assetId)}&t=${sec}`;

/** 元の置き場所で開く先 */
export const youtubeHref = (yt: string): string => `https://www.youtube.com/watch?v=${yt}`;
export const driveHref = (drive: string): string => `https://drive.google.com/file/d/${encodeURIComponent(drive)}/view`;
/** 埋め込む再生画面。`DriveFrame` で出す */
export const drivePreviewHref = (drive: string, autoplay = false, sec = 0): string => {
  // Drive は再生の位置を外に教えないが、開くときの時刻は受け取る (2027-01-01 に確認)
  const q = [autoplay && "autoplay=1", sec > 0 && `t=${Math.floor(sec)}`].filter(Boolean).join("&");
  return `https://drive.google.com/file/d/${encodeURIComponent(drive)}/preview${q ? `?${q}` : ""}`;
};

const norm = (s: string) => s.normalize("NFKC").toLowerCase();

/** 番組名・題・年・月で探す。空白で区切った言葉を全部含むもの */
export function findVideos(videos: WatchVideo[], text: string): WatchVideo[] {
  const words = norm(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return videos;
  return videos.filter((v) => {
    const g = watchGroup(v.group)!;
    const [y, m] = v.date?.split("-") ?? [];
    const all = norm(`${g.name} ${g.short} ${videoTitle(v)} ${v.disc ?? ""}${y ? ` ${y}年${Number(m)}月` : ""}`);
    return words.every((w) => all.includes(w));
  });
}

/** 年ごとの見出しに分ける。並びはそのまま */
export function byYear(videos: WatchVideo[]): { label: string; videos: WatchVideo[] }[] {
  const out = new Map<string, WatchVideo[]>();
  for (const v of videos) {
    const label = v.date ? `${v.date.slice(0, 4)}年` : "日付なし";
    out.set(label, [...(out.get(label) ?? []), v]);
  }
  return [...out].map(([label, list]) => ({ label, videos: list }));
}
