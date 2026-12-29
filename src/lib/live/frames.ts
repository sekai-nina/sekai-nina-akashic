/**
 * ライブ映像の衣装のコマ (docs/live-frames.md) を、衣装ごとに分ける・まとめる・最初に選ぶ計算。
 * DB を触らない純粋関数で、画面とサーバーの両方が使う
 */

/** 衣装の分け方の計算に要る分だけ */
export interface FramePlace {
  id: string;
  /** 公演日 (YYYY-MM-DD) */
  date: string;
  atMs: number;
  song: string;
  outfit: number;
  /** 「違う人・使えない」にしたもの。画面の衣装には数えない */
  rejected?: boolean;
}

/** 画面に渡すコマ。置き場所 (key) は渡さず、期限つきの URL だけ */
export interface LiveFrameView extends FramePlace {
  /** 絵と曲を持つ衣装 (docs/live-outfits.md)。まだ分けていなければ null */
  outfitId: string | null;
  unsure: boolean;
  rejected: boolean;
  isRef: boolean;
  /** 全体のコマの中の、切り抜いた範囲 (割合) */
  rect: { x: number; y: number; w: number; h: number };
  /** 一覧に出す小さい画像 */
  thumbUrl: string | null;
  fullUrl: string | null;
}

/** 一覧用の小さい画像の置き場所。切り抜きと同じ所に、名前だけ変えて置く */
export const frameThumbKey = (cropKey: string) => cropKey.replace(/-crop\.webp$/, "-thumb.webp");

/** 1 着につき、最初に選んでおく枚数 */
export const PRESELECT_PER_OUTFIT = 2;

/** 「88:34」(録画の頭からの分:秒) */
export function frameTime(atMs: number): string {
  const sec = Math.floor(atMs / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** 「7/15」 */
export function frameDay(date: string): string {
  const [, m, d] = date.split("-");
  return `${Number(m)}/${Number(d)}`;
}

/** 参照の一覧に出す名前。例: 「衣装 2 7/15 101:05 SHUWA SHUWA」 */
export function frameTitle(f: FramePlace): string {
  return `衣装 ${f.outfit} ${frameDay(f.date)} ${frameTime(f.atMs)} ${f.song}`.trim();
}

const byTime = (a: FramePlace, b: FramePlace) => a.date.localeCompare(b.date) || a.atMs - b.atMs;

/** 衣装の番号 (小さい順・重なりなし) */
export function outfitNumbers(frames: Pick<FramePlace, "outfit">[]): number[] {
  return [...new Set(frames.map((f) => f.outfit))].sort((a, b) => a - b);
}

/** その衣装で映っている曲 (映った順・重なりなし) */
export function outfitSongs(frames: FramePlace[]): string[] {
  return [...new Set([...frames].sort(byTime).map((f) => f.song).filter(Boolean))];
}

/** 変わる分だけ。番号は 1 から詰め直す */
function renumber<T extends FramePlace>(frames: T[], next: (f: T) => number): { id: string; outfit: number }[] {
  const numbers = [...new Set(frames.map(next))].sort((a, b) => a - b);
  return frames
    .map((f) => ({ id: f.id, outfit: numbers.indexOf(next(f)) + 1, was: f.outfit }))
    .filter((f) => f.outfit !== f.was)
    .map(({ id, outfit }) => ({ id, outfit }));
}

/** 「上とまとめる」。画面で 1 つ上に見えている衣装に合わせる (全部却下した衣装は飛ばす)。最初の衣装・無い番号なら null */
export function mergeIntoPrevious(frames: FramePlace[], outfit: number): { id: string; outfit: number }[] | null {
  const numbers = outfitNumbers(frames.filter((f) => !f.rejected));
  const i = numbers.indexOf(outfit);
  if (i <= 0) return null;
  return renumber(frames, (f) => (f.outfit === outfit ? numbers[i - 1] : f.outfit));
}

/**
 * 「この曲から別の衣装にする」。同じ衣装のうち、その曲から後ろを次の番号に分ける。
 *
 * 1 つの衣装に 2 日分のコマが入っているので、日ごとに切れ目を探す。同じ曲があればその曲から、
 * 無い日は「分けるほうに入った曲」が最初に出てくる所から。どちらも無い日は動かさない。
 * その衣装の最初の曲で分けようとしたとき (何も残らない) は null
 */
export function splitFromSong(frames: FramePlace[], frameId: string): { id: string; outfit: number }[] | null {
  const at = frames.find((f) => f.id === frameId);
  if (!at) return null;
  const same = frames.filter((f) => f.outfit === at.outfit);
  const startOn = (date: string, songs: Set<string>) => {
    const times = same.filter((f) => f.date === date && songs.has(f.song)).map((f) => f.atMs);
    return times.length > 0 ? Math.min(...times) : null;
  };
  const moved = new Set<string>();
  const take = (date: string, songs: Set<string>) => {
    const start = startOn(date, songs);
    if (start === null) return;
    for (const f of same) if (f.date === date && f.atMs >= start) moved.add(f.id);
  };
  take(at.date, new Set([at.song]));
  const movedSongs = new Set(same.filter((f) => moved.has(f.id)).map((f) => f.song));
  for (const date of new Set(same.map((f) => f.date))) {
    if (date === at.date) continue;
    take(date, startOn(date, new Set([at.song])) !== null ? new Set([at.song]) : movedSongs);
  }
  if (moved.size === same.length) return null;
  return renumber(frames, (f) => (moved.has(f.id) ? f.outfit + 0.5 : f.outfit));
}

/** 最初に選んでおくコマ。もう参照に入れたものがあればそれ、無ければ 1 着につき先頭の 2 枚 (上限まで) */
export function initialPick(frames: LiveFrameView[], max: number): string[] {
  const usable = frames.filter((f) => !f.rejected);
  const refs = usable.filter((f) => f.isRef);
  if (refs.length > 0) return refs.map((f) => f.id);
  return outfitNumbers(usable)
    .flatMap((n) => usable.filter((f) => f.outfit === n && !f.unsure).slice(0, PRESELECT_PER_OUTFIT))
    .slice(0, max)
    .map((f) => f.id);
}
