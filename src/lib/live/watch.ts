/**
 * ライブを曲ごとに見返す画面 (docs/live-songs.md) の並べ方。DB を触らない純粋関数
 */
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { frameDay } from "./frames";
import { clipsForSetlist, type LiveSongClipView } from "./song-clips";

export interface WatchPerformance {
  date: string;
  label: string;
  venue: string;
  setlist: { title: string; section: string; participated: boolean; center: boolean }[];
}

/** 絵を決めて曲を確かめた衣装 */
export interface WatchOutfit {
  id: string;
  no: number;
  name: string;
  imageUrl: string | null;
}

export interface WatchLive {
  id: string;
  name: string;
  /** 日付の順 */
  performances: WatchPerformance[];
  outfits: WatchOutfit[];
}

export interface WornSong {
  outfitId: string | null;
  date: string;
  label: string;
  title: string;
}

/** その公演での 1 曲 */
export interface WatchTake {
  /** 公演の番号 (`performances` の添字) と、その公演の中の曲番 (1 始まり) */
  show: number;
  no: number;
  participated: boolean;
  center: boolean;
  outfitId: string | null;
  clip: LiveSongClipView | null;
}

/** 画面の 1 行。2 公演をまとめたときは、両方の公演の `takes` を持つ */
export interface WatchRow {
  key: string;
  title: string;
  section: string;
  takes: WatchTake[];
}

/** これより公演が多いライブは、まとめずに日を切り替える */
export const MERGE_SHOWS = 2;

/** 「7/15」。同じ日に 2 公演あれば「7/15 昼公演」 */
export function showName(performances: { date: string; label: string }[], i: number): string {
  const p = performances[i];
  const alone = performances.filter((q) => q.date === p.date).length === 1;
  return alone || !p.label ? frameDay(p.date) : `${frameDay(p.date)} ${p.label}`;
}

/** 一覧の 1 行に出す会場。何か所も回ったツアーは、初日の会場に「ほか」 */
export function venueText(venues: string[]): string {
  const all = [...new Set(venues.filter(Boolean))];
  return all.length > 1 ? `${all[0]} ほか` : (all[0] ?? "");
}

/** 一覧の 1 行に出す日付。年は見出しにあるので、年をまたぐときだけ書く。「7/15〜7/16」 */
export function daysText(dates: string[]): string {
  const [first, last] = [dates[0], dates[dates.length - 1]];
  if (!first) return "公演未設定";
  if (last === first) return frameDay(first);
  return `${frameDay(first)}〜${last.slice(0, 4) === first.slice(0, 4) ? "" : `${last.slice(0, 4)}/`}${frameDay(last)}`;
}

/** その公演の分。呼び分けをあとで変えても、その日に 1 公演なら切れないようにする */
function ofShow<T extends { date: string; label: string }>(performances: WatchPerformance[], show: number, all: T[]): T[] {
  const p = performances[show];
  const alone = performances.filter((q) => q.date === p.date).length === 1;
  return all.filter((x) => x.date === p.date && (alone || x.label === p.label));
}

/** その公演のセトリの行ごとの動画。曲順がずれても、曲名で合わせる */
export function clipsOfShow<T extends { date: string; label: string; position: number; title: string }>(performances: WatchPerformance[], show: number, clips: T[]): (T | null)[] {
  return clipsForSetlist(performances[show].setlist.map((s, position) => ({ position, title: s.title })), ofShow(performances, show, clips));
}

function takesOf(performances: WatchPerformance[], show: number, worn: WornSong[], clips: LiveSongClipView[]): WatchTake[] {
  const p = performances[show];
  const found = clipsOfShow(performances, show, clips);
  const left = ofShow(performances, show, worn);
  return p.setlist.map((s, i) => {
    const w = s.participated ? left.findIndex((x) => normalizeSongTitle(x.title) === normalizeSongTitle(s.title)) : -1;
    const outfitId = w < 0 ? null : left.splice(w, 1)[0].outfitId;
    return { show, no: i + 1, participated: s.participated, center: s.center, outfitId, clip: found[i] };
  });
}

/** セトリの行。渡した公演 (1 つか 2 つ) を 1 本にまとめる。片方の日だけの曲は、順番の合う所に入る */
export function watchRows(performances: WatchPerformance[], shows: number[], worn: WornSong[], clips: LiveSongClipView[]): WatchRow[] {
  const lists = shows.map((i) => {
    const p = performances[i];
    return takesOf(performances, i, worn, clips).map((take, n) => ({ title: p.setlist[n].title, section: p.setlist[n].section, take }));
  });
  const row = (x: (typeof lists)[number][number], y?: (typeof lists)[number][number]): WatchRow => ({
    key: `${x.take.show}-${x.take.no}`,
    title: x.title,
    section: x.section,
    takes: y ? [x.take, y.take] : [x.take],
  });
  const [a = [], b = []] = lists;
  const same = (i: number, j: number) => normalizeSongTitle(a[i].title) === normalizeSongTitle(b[j].title) && a[i].section === b[j].section;
  // いちばん長く順番のそろう組み合わせ
  const long = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) long[i][j] = same(i, j) ? 1 + long[i + 1][j + 1] : Math.max(long[i + 1][j], long[i][j + 1]);
  const out: WatchRow[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(i, j)) out.push(row(a[i++], b[j++]));
    else if (i < a.length && (j >= b.length || long[i + 1][j] >= long[i][j + 1])) out.push(row(a[i++]));
    else out.push(row(b[j++]));
  }
  return out;
}

export type PlayableTake = WatchTake & { clip: LiveSongClipView & { url: string } };
export const isPlayable = (t: WatchTake | undefined): t is PlayableTake => !!t?.clip?.url;

/** その行で再生するもの。選んでいる日を先に。`own` なら坂井新奈が出た日の分だけから選ぶ */
export function pickTake(row: WatchRow, day: number, own = false): PlayableTake | undefined {
  const all = row.takes.filter(isPlayable).filter((t) => !own || t.participated);
  return all.find((t) => t.show === day) ?? all[0];
}

/** `from` 行目の次 (前) に再生するもの */
export function nextTake(rows: WatchRow[], from: number, step: 1 | -1, day: number, own: boolean): PlayableTake | undefined {
  for (let i = from + step; i >= 0 && i < rows.length; i += step) {
    const t = pickTake(rows[i], day, own);
    if (t) return t;
  }
}

/** その公演のその曲がある行の番号。無ければ -1 */
export const rowOfTake = (rows: WatchRow[], t: { show: number; no: number } | null) => (t ? rows.findIndex((r) => r.takes.some((x) => x.show === t.show && x.no === t.no)) : -1);

export interface WatchGroup {
  key: string;
  /** 「アンコール」など。本編は空 */
  section: string;
  /** 着ていた衣装と、日で違うときの日 */
  outfits: { outfit: WatchOutfit; shows: number[] }[];
  /** `rows` の添字 */
  rows: number[];
}

/** 続けて同じ衣装の曲を 1 つのまとまりにする。アンコールは衣装が日で違っても 1 つ */
export function watchGroups(rows: WatchRow[], outfits: WatchOutfit[]): WatchGroup[] {
  const known = new Map(outfits.map((o) => [o.id, o]));
  const groups: (WatchGroup & { id: string })[] = [];
  rows.forEach((r, i) => {
    const worn = r.takes.flatMap((t) => (t.outfitId && known.has(t.outfitId) ? [{ id: t.outfitId, show: t.show }] : []));
    const id = r.section || [...new Set(worn.map((w) => w.id))].join("+");
    let g = groups.at(-1);
    if (!g || g.id !== id) groups.push((g = { id, key: r.key, section: r.section, outfits: [], rows: [] }));
    g.rows.push(i);
    for (const w of worn) {
      const had = g.outfits.find((o) => o.outfit.id === w.id);
      if (!had) g.outfits.push({ outfit: known.get(w.id)!, shows: [w.show] });
      else if (!had.shows.includes(w.show)) had.shows.push(w.show);
    }
  });
  return groups.map(({ id: _id, ...g }) => g);
}

/** 「坂井新奈が出た曲」の数の文。曲順の入っていない公演は数えない */
export function countText(performances: WatchPerformance[], shows: number[]): string {
  const counts = shows.map((i) => ({ i, all: performances[i].setlist.length, own: performances[i].setlist.filter((s) => s.participated).length })).filter((c) => c.all > 0);
  const say = (c: { all: number; own: number }) => (c.own === c.all ? `全${c.all}曲` : `${c.all}曲のうち${c.own}曲`);
  if (counts.length === 0) return "";
  if (counts.length === 1) return say(counts[0]);
  if (counts.every((c) => c.all === counts[0].all && c.own === counts[0].own)) return `どちらも${say(counts[0])}`;
  return counts.map((c) => `${showName(performances, c.i)}は${say(c)}`).join("、");
}

/**
 * その公演のその曲を開く画面。曲を選んだ所まで送り、動画は押すまで読み込まない。
 * `?` ではなく `#` に書く: 曲を替えるたびに `?` を書き換えると、Next が別のページとみなし、描き直しのときに一番上へ戻る
 */
export function watchHref(liveId: string, at?: { date: string; label: string; no: number }): string {
  return `/lives/${liveId}/watch${at ? `#${new URLSearchParams({ d: at.date, ...(at.label && { l: at.label }), n: String(at.no) })}` : ""}`;
}

/** 「3:05」。曲の前は「−0:12」 */
export function clock(sec: number): string {
  if (sec < 0) return `−${clock(-sec)}`;
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}
