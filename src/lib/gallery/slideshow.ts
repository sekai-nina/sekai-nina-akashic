/**
 * ギャラリーのスライドショーで「次に何を流すか」を決める部分 (画面・DB に触らない)。
 *
 * 1 周 = 今の絞り込みに入るアセットすべて。順番なら一覧と同じ並び、ランダムなら周ごとに混ぜ直す。
 * 中身 (署名付き URL) は数件ずつしか読まないので、何時間流しても手元に溜まらず、URL の期限 (6 時間) も切れない。
 * 周の変わり目で id を読み直すので、流している間に増えたものも次の周から入る。
 */
import type { GalleryItem } from "@/app/(main)/gallery/gallery-types";

export type SlideshowOrder = "sequential" | "random";

/** 1 回に中身を読むアセットの数 */
export const SLIDESHOW_CHUNK = 8;

/** Fisher–Yates。元の配列は変えない */
export function shuffle<T>(arr: readonly T[], rand: () => number = Math.random): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 次の周の並び。ランダムは、前の周の最後に流したものを先頭に置かない (周の変わり目で同じものが続かないように)
 */
export function cycleOrder(
  ids: readonly string[],
  order: SlideshowOrder,
  lastId: string | null,
  rand: () => number = Math.random
): string[] {
  if (order === "sequential") return [...ids];
  const a = shuffle(ids, rand);
  if (a.length > 1 && lastId !== null && a[0] === lastId) {
    const j = 1 + Math.floor(rand() * (a.length - 1));
    [a[0], a[j]] = [a[j], a[0]];
  }
  return a;
}

/**
 * スライドショーで流せるか。画像はサムネイル (公開 R2) があるもの、動画・音声は再生用コピー (非公開 R2) の
 * 署名付き URL があるものだけ。Drive の中継は Vercel の転送量に課金されるので使わない
 */
export function slideshowPlayable(item: GalleryItem): boolean {
  if (item.kind === "image") return !!item.thumbnailUrl;
  if (item.kind === "video" || item.kind === "audio") return !!item.playbackUrl;
  return false;
}

/** 動画・音声を止めて次へ送る位置 (秒)。上限が 0 なら最後まで */
export function mediaStopAt(maxSec: number): number | null {
  return maxSec > 0 ? maxSec : null;
}

export interface SlideshowFetchers {
  /** 絞り込みに入るアセットの id (一覧と同じ並び) */
  ids(): Promise<string[]>;
  /** 渡した id の中身を渡した順に */
  items(ids: string[]): Promise<GalleryItem[]>;
}

/**
 * 流す順の待ち行列。next() で 1 件ずつ取り出し、手元が少なくなったら次の数件を読む。
 * 最後まで行ったら id を読み直して次の周へ (ランダムは混ぜ直す)。1 周回って 1 件も流せなければ null を返す
 */
export class SlideshowQueue {
  private order: string[] = [];
  private pos = 0;
  private buffer: GalleryItem[] = [];
  private lastId: string | null = null;
  /** 今の周で流せたものの数。周の変わり目に 0 なら、何度回っても流せない */
  private playableThisCycle = 0;
  private started = false;
  private exhausted = false;
  private filling: Promise<void> | null = null;

  constructor(
    private readonly fetchers: SlideshowFetchers,
    private readonly mode: SlideshowOrder,
    private readonly rand: () => number = Math.random
  ) {}

  /** 読んである次の数件 (先読み用。取り出さない) */
  peek(n: number): GalleryItem[] {
    return this.buffer.slice(0, n);
  }

  /** 手元に n 件そろうまで読む (読み切れなければそこまで) */
  async ensure(n: number): Promise<void> {
    while (this.buffer.length < n && !this.exhausted) {
      await this.fill();
    }
  }

  /** 取り出したが出さなかったもの (送りが取り消された) を先頭に戻す */
  pushFront(item: GalleryItem): void {
    this.buffer.unshift(item);
  }

  async next(): Promise<GalleryItem | null> {
    await this.ensure(1);
    const item = this.buffer.shift() ?? null;
    if (item) this.lastId = item.assetId;
    return item;
  }

  private fill(): Promise<void> {
    // 同時に呼ばれても読むのは 1 回
    if (!this.filling) {
      this.filling = this.fillOnce().finally(() => {
        this.filling = null;
      });
    }
    return this.filling;
  }

  private async fillOnce(): Promise<void> {
    if (this.pos >= this.order.length) {
      if (this.started && this.playableThisCycle === 0) {
        this.exhausted = true;
        return;
      }
      const ids = await this.fetchers.ids();
      this.started = true;
      this.playableThisCycle = 0;
      if (ids.length === 0) {
        this.exhausted = true;
        return;
      }
      this.order = cycleOrder(ids, this.mode, this.lastId, this.rand);
      this.pos = 0;
    }
    const chunk = this.order.slice(this.pos, this.pos + SLIDESHOW_CHUNK);
    this.pos += chunk.length;
    let items = (await this.fetchers.items(chunk)).filter(slideshowPlayable);
    // 長い動画の切り抜きは 1 本から何本も出るので、ランダムなら読んだ分の中でも混ぜる
    if (this.mode === "random") items = shuffle(items, this.rand);
    this.playableThisCycle += items.length;
    this.buffer.push(...items);
  }
}
