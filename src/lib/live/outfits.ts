/**
 * ライブの衣装ごとの絵と曲 (docs/live-outfits.md) の計算。
 * DB を触らない純粋関数で、画面とサーバーの両方が使う
 */
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { frameDay } from "./frames";

export const MAX_OUTFITS = 50;
export const MAX_OUTFIT_NAME = 40;
export const MAX_OUTFIT_NOTE = 100;
export const MAX_OUTFIT_SCENE = 20;
export const MAX_OUTFIT_SONGS = 1000;

/** どの曲でどの衣装だったか。配列の順が、その公演の中の順番 */
export interface OutfitSong {
  /** null = 衣装が分からない曲 */
  outfitId: string | null;
  /** 公演日 (YYYY-MM-DD) と、同じ日の呼び分け */
  date: string;
  label: string;
  title: string;
  /** 衣装に自信がない */
  unsure: boolean;
}

export type OutfitSongRow = OutfitSong & { id: string };

interface DraftFrame {
  outfitId: string | null;
  date: string;
  atMs: number;
  song: string;
  unsure: boolean;
  rejected: boolean;
}

interface DraftPerformance {
  date: string;
  label: string;
  setlist: { title: string; participated: boolean }[];
}

/** 曲ではないコマの名前 */
const isSong = (title: string) => title.trim() !== "" && !/^(MC|ＭＣ)$/i.test(title.trim());

export const performanceKey = (p: { date: string; label: string }) => `${p.date} ${p.label}`;

/** 「7/15」「7/15 昼公演」 */
export const performanceName = (p: { date: string; label: string }) => `${frameDay(p.date)} ${p.label}`.trim();

/**
 * 着ていた曲の下書きを、コマの曲名から作る。人が確かめる前のもの。
 *
 * 1 日の中は映った順。自信のないコマにしか無い曲は `unsure`。
 * セトリがあれば、出ているのにコマが無い曲を「衣装が分からない曲」として、順番の合う所に入れる
 */
export function draftOutfitSongs(frames: DraftFrame[], performances: DraftPerformance[]): OutfitSong[] {
  const dates = [...new Set([...frames.map((f) => f.date), ...performances.map((p) => p.date)])].sort();
  return dates.flatMap((date) => {
    const shows = performances.filter((p) => p.date === date);
    // 同じ日に 2 公演あると、コマがどちらのものか分からない。呼び分けは人に選んでもらう
    const only = shows.length === 1 ? shows[0] : null;
    const label = only?.label ?? "";
    const rows: OutfitSong[] = [];
    const seen = new Map<string, OutfitSong>();
    const used = frames
      .filter((f) => f.date === date && f.outfitId !== null && !f.rejected && isSong(f.song))
      .sort((a, b) => a.atMs - b.atMs);
    for (const f of used) {
      const key = `${f.outfitId} ${normalizeSongTitle(f.song)}`;
      const had = seen.get(key);
      if (had) {
        if (!f.unsure) had.unsure = false;
        continue;
      }
      const row = { outfitId: f.outfitId, date, label, title: f.song.trim(), unsure: f.unsure };
      seen.set(key, row);
      rows.push(row);
    }
    // コマが 1 枚も無い日は、曲だけを並べても手がかりにならない
    if (!only || rows.length === 0) return rows;

    const place = new Map<string, number>();
    only.setlist.forEach((s, i) => {
      const key = normalizeSongTitle(s.title);
      if (!place.has(key)) place.set(key, i);
    });
    const shown = new Set(rows.map((r) => normalizeSongTitle(r.title)));
    for (const [i, s] of only.setlist.entries()) {
      if (!s.participated || shown.has(normalizeSongTitle(s.title))) continue;
      shown.add(normalizeSongTitle(s.title));
      const next = rows.findIndex((r) => (place.get(normalizeSongTitle(r.title)) ?? -1) > i);
      rows.splice(next < 0 ? rows.length : next, 0, { outfitId: null, date, label, title: s.title, unsure: false });
    }
    return rows;
  });
}

/**
 * 公演ごとに分ける (日付の順。公演の中の並びは変えない)。同じ日の公演は `performances` の順で、
 * 渡さなければ先に出てきた順 (呼び分けの文字の順にすると「夜」が「昼」より前になる)
 */
export function groupByPerformance<T extends { date: string; label: string }>(rows: T[], performances: { date: string; label: string }[] = []): { key: string; date: string; label: string; rows: T[] }[] {
  const groups = new Map<string, { key: string; date: string; label: string; rows: T[] }>(
    performances.map((p) => [performanceKey(p), { key: performanceKey(p), date: p.date, label: p.label, rows: [] }])
  );
  for (const r of rows) {
    const key = performanceKey(r);
    const g = groups.get(key) ?? { key, date: r.date, label: r.label, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.rows.length > 0).sort((a, b) => a.date.localeCompare(b.date));
}

/** 曲の並びの版。保存する間に、ほかの画面で変わっていないかを見る */
export const songsVersion = (rows: { id: string; outfitId: string | null }[]) => rows.map((r) => `${r.id}:${r.outfitId ?? ""}`).sort().join(",");

/** 曲の組が変わった衣装 (並べ替えだけなら変わらない)。「確かめた」を外す相手 */
export function outfitsWithChangedSongs(before: OutfitSong[], after: OutfitSong[]): string[] {
  const sets = (rows: OutfitSong[]) => {
    const out = new Map<string, string[]>();
    for (const r of rows) if (r.outfitId) out.set(r.outfitId, [...(out.get(r.outfitId) ?? []), JSON.stringify([r.date, r.label, normalizeSongTitle(r.title), r.unsure])]);
    return out;
  };
  const [a, b] = [sets(before), sets(after)];
  const same = (id: string) => (a.get(id) ?? []).sort().join() === (b.get(id) ?? []).sort().join();
  return [...new Set([...a.keys(), ...b.keys()])].filter((id) => !same(id));
}

/** あとから作った衣装の曲を足す。同じ日の同じ曲が「分からない曲」にあれば、行を増やさずその行を埋める */
export function addDraftSongs(had: OutfitSong[], draft: OutfitSong[]): OutfitSong[] {
  const rows = had.map((r) => ({ ...r }));
  for (const d of draft) {
    const unknown = rows.find((r) => r.outfitId === null && r.date === d.date && normalizeSongTitle(r.title) === normalizeSongTitle(d.title));
    if (unknown) Object.assign(unknown, { outfitId: d.outfitId, unsure: d.unsure });
    else rows.push(d);
  }
  return rows;
}

/**
 * コマの分け方が変わったあと (まとめる・分ける・コマを足す)、衣装の行をどう追わせるか。
 *
 * - 2 つの衣装が 1 つの番号に入った → 着た順が先の衣装に寄せ、残りは `absorb`
 * - 1 つの衣装が 2 つの番号に分かれた → 小さい番号が元の衣装。残りは新しい衣装 (`create`)
 * - どの衣装にも結び付いていないコマだけの番号 → `linkNew` のときだけ新しい衣装にする
 */
export function planOutfitLinks(
  frames: { id: string; outfit: number; outfitId: string | null }[],
  /** 着た順 */
  outfitIds: string[],
  linkNew: boolean
): {
  absorb: { from: string; into: string }[];
  create: { frameIds: string[]; /** 分けた元。null は末尾に足す */ after: string | null }[];
  link: { outfitId: string; frameIds: string[] }[];
} {
  const rank = new Map(outfitIds.map((id, i) => [id, i]));
  const numbers = [...new Set(frames.map((f) => f.outfit))].sort((a, b) => a - b);
  const taken = new Set<string>();
  const absorb: { from: string; into: string }[] = [];
  const create: { frameIds: string[]; after: string | null }[] = [];
  const link: { outfitId: string; frameIds: string[] }[] = [];
  for (const n of numbers) {
    const group = frames.filter((f) => f.outfit === n);
    const owners = [...new Set(group.flatMap((f) => (f.outfitId ? [f.outfitId] : [])))].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
    const free = owners.filter((id) => !taken.has(id));
    if (owners.length === 0) {
      if (linkNew) create.push({ frameIds: group.map((f) => f.id), after: null });
      continue;
    }
    if (free.length === 0) {
      create.push({ frameIds: group.map((f) => f.id), after: owners[0] });
      continue;
    }
    const [into, ...rest] = free;
    free.forEach((id) => taken.add(id));
    // ほかの番号にもコマが残っている衣装は、消さずに残す
    for (const from of rest) if (!frames.some((f) => f.outfitId === from && f.outfit !== n)) absorb.push({ from, into });
    const move = group.filter((f) => f.outfitId !== into).map((f) => f.id);
    if (move.length > 0) link.push({ outfitId: into, frameIds: move });
  }
  return { absorb, create, link };
}

/** 衣装の番号を、衣装の着た順に合わせる。結び付いていないコマは後ろの番号に送る。変わる分だけ返す */
export function framesInOutfitOrder(frames: { id: string; outfit: number; outfitId: string | null }[], outfitIds: string[]): { outfit: number; frameIds: string[] }[] {
  const loose = [...new Set(frames.filter((f) => !f.outfitId).map((f) => f.outfit))].sort((a, b) => a - b);
  const next = (f: (typeof frames)[number]) => (f.outfitId ? outfitIds.indexOf(f.outfitId) + 1 : outfitIds.length + loose.indexOf(f.outfit) + 1);
  const byNumber = new Map<number, string[]>();
  for (const f of frames) if (next(f) !== f.outfit) byNumber.set(next(f), [...(byNumber.get(next(f)) ?? []), f.id]);
  return [...byNumber].map(([outfit, frameIds]) => ({ outfit, frameIds }));
}

/** 絵の用が済んだか。「絵を出さない」衣装は、絵を決めなくてよい */
export const pictureDone = (o: { hidePicture: boolean; sketchKey: string | null }) => o.hidePicture || !!o.sketchKey;

/** 記事の `live.outfits` の 1 着 (docs/live-outfits.md)。キーを変えるときは公開サイトも直す */
export interface OutfitExtra {
  id: string;
  order: number;
  name?: string;
  note?: string;
  /** 絵を出さない衣装には無い */
  image?: string;
  /** 絵を出さない衣装にだけ付く */
  picture?: false;
  /** 絵を出さない行の見出し (「アンコール」など) */
  scene?: string;
  songs: OutfitSongExtra[];
}
export interface OutfitSongExtra {
  date: string;
  label?: string;
  /** 全公演・全衣装と「分からない曲」を通した番号 (1 始まり) */
  order: number;
  title: string;
  unsure?: true;
}

/**
 * 公開サイトへ渡す形。**絵を確定し (「絵を出さない」なら要らない)、曲を確かめた衣装だけ**を出す (下書きを確かなものとして出さない)。
 * 1 着も無ければ空のオブジェクトなので、今の記事の設定欄は変わらない
 */
export function outfitsForArticle(
  outfits: { id: string; name: string; note: string; image: string | null; hidePicture: boolean; scene: string; songsChecked: boolean }[],
  songs: OutfitSong[]
): { outfits?: OutfitExtra[]; outfit_unknown_songs?: OutfitSongExtra[] } {
  const rows = groupByPerformance(songs).flatMap((g) => g.rows).map((r, i) => ({
    outfitId: r.outfitId,
    out: { date: r.date, ...(r.label ? { label: r.label } : {}), order: i + 1, title: r.title, ...(r.unsure ? { unsure: true as const } : {}) },
  }));
  const of = (id: string | null) => rows.filter((r) => r.outfitId === id).map((r) => r.out);
  const ready = outfits.flatMap((o, i): OutfitExtra[] => {
    if (!o.songsChecked) return [];
    const picture = o.hidePicture ? { picture: false as const, ...(o.scene ? { scene: o.scene } : {}) } : o.image ? { image: o.image } : null;
    return picture ? [{ id: o.id, order: i + 1, ...(o.name ? { name: o.name } : {}), ...(o.note ? { note: o.note } : {}), ...picture, songs: of(o.id) }] : [];
  });
  if (ready.length === 0) return {};
  const unknown = of(null);
  return { outfits: ready, ...(unknown.length > 0 ? { outfit_unknown_songs: unknown } : {}) };
}

/** 記事の `live.performances[].setlist` の 1 曲 (docs/live-outfits.md)。キーを変えるときは公開サイトも直す */
export interface SetlistExtra {
  title: string;
  /** 本編には付かない */
  section?: string;
  participated: boolean;
  center?: true;
  /** `live.outfits` に出ている衣装の id */
  outfit?: string;
  outfit_unsure?: true;
}

/**
 * 公演ごとの全曲に、着ていた衣装を付ける (返す順は `performances` と同じ)。
 *
 * セトリと衣装の曲は行でつながっていないので、公演と曲名で合わせる。同じ曲を 2 回やった公演は、出てきた順に合わせ、
 * 数が合わないときは自信なしにする。衣装を付けるのは、出た曲で、`shown` (記事に出す衣装) にあるものだけ
 */
export function setlistsForArticle(
  performances: { date: string; label: string; setlist: { title: string; section: string; participated: boolean; center: boolean }[] }[],
  songs: OutfitSong[],
  shown: Set<string>
): SetlistExtra[][] {
  return performances.map((p) => {
    // 公演の呼び分けをあとで変えても、その日に 1 公演なら切れないようにする
    const only = performances.filter((q) => q.date === p.date).length === 1;
    const wornOf = (title: string) => songs.filter((s) => s.date === p.date && (only || s.label === p.label) && normalizeSongTitle(s.title) === normalizeSongTitle(title));
    const sung = p.setlist.filter((s) => s.participated);
    return p.setlist.map((s): SetlistExtra => {
      const base = { title: s.title, ...(s.section ? { section: s.section } : {}), participated: s.participated };
      if (!s.participated) return base;
      const same = sung.filter((x) => normalizeSongTitle(x.title) === normalizeSongTitle(s.title));
      const worn = wornOf(s.title);
      const row = worn[same.indexOf(s)];
      const unsure = row?.unsure || worn.length !== same.length;
      return {
        ...base,
        ...(s.center ? { center: true as const } : {}),
        ...(row?.outfitId && shown.has(row.outfitId) ? { outfit: row.outfitId, ...(unsure ? { outfit_unsure: true as const } : {}) } : {}),
      };
    });
  });
}
