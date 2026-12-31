/**
 * ライブの絵の登録 (`pnpm cli:live-thumbs`。docs/live-thumbs.md) の、目録の形と計算。DB も R2 も触らない
 */
import { z } from "zod";
import { clipsForSetlist, type LiveSongClipView } from "./song-clips";

const ratio = z.number().min(0).max(1);
/** 一覧の絵の幅。PC でも 400px 弱でしか出さない */
export const THUMB_WIDTH = 480;
export const THUMB_HEIGHT = 270;

/** 映像から切り出したコマ */
const FrameSchema = z
  .object({
    /** 公演日 (YYYY-MM-DD) と、同じ日の呼び分け。日の分からない映像 (円盤など) は空 */
    date: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).default(""),
    label: z.string().max(100).default(""),
    /** 曲名。曲ごとの動画があれば、その曲の行にも出る */
    title: z.string().trim().max(100).default(""),
    /** その公演の何曲目か (0 から)。同じ曲を 2 回披露した公演で、どちらの絵かを決める */
    position: z.number().int().min(0).max(200).optional(),
    /** 元の動画のアセットの id と、その頭からの秒 */
    video: z.string().min(1),
    atSec: z.number().min(0),
    /** 目録のファイルから見た、1080p のコマの場所と、使う範囲 (割合) */
    file: z.string().min(1),
    rect: z.object({ x: ratio, y: ratio, w: ratio, h: ratio }).strict(),
    score: z.number().optional(),
  })
  .strict();

/** Akashic にある、そのライブの写真 */
const PhotoSchema = z.object({ asset: z.string().min(1), caption: z.string().trim().min(1).max(100), focusY: ratio.default(0.5) }).strict();

export const ThumbManifestSchema = z
  .object({
    /** `Live.id` */
    live: z.string().min(1),
    /** 先頭の 1 枚が一覧に出る */
    thumbs: z.array(z.union([FrameSchema, PhotoSchema])).min(1).max(300),
  })
  .strict();

export type ThumbManifest = z.infer<typeof ThumbManifestSchema>;
export type FrameThumb = z.infer<typeof FrameSchema>;
export type PhotoThumb = z.infer<typeof PhotoSchema>;
export const isPhoto = (t: FrameThumb | PhotoThumb): t is PhotoThumb => "asset" in t;

/** 非公開バケットでの置き場所。中身 (SHA-256) で決まるので、作り直しても前の絵を上書きしない */
export const thumbKey = (liveId: string, sha256: string) => `live-thumbs/${liveId}/${sha256.slice(0, 20)}.webp`;

/** 選ぶ画面に出す説明 */
export function thumbCaption(t: Pick<FrameThumb, "date" | "label" | "title">): string {
  const [, m, d] = t.date.split("-");
  return [t.date && `${Number(m)}/${Number(d)}`, t.label, t.title].filter(Boolean).join(" ");
}

/**
 * 絵ごとの、結ぶ曲の動画の id。同じ公演の同じ曲に結び、1 曲に 1 枚だけ (先の絵)。
 * `taken` は、もう絵のある曲の動画。流し直しても 2 枚目を結ばない
 */
export function clipIds(thumbs: (FrameThumb | PhotoThumb)[], clips: Pick<LiveSongClipView, "id" | "date" | "label" | "position" | "title">[], taken: Iterable<string>): (string | null)[] {
  const used = new Set(taken);
  return thumbs.map((t) => {
    if (isPhoto(t) || !t.title) return null;
    const same = clips.filter((c) => c.date === t.date && c.label === t.label && !used.has(c.id) && (t.position === undefined || c.position === t.position));
    const id = clipsForSetlist([{ position: t.position ?? 0, title: t.title }], same)[0]?.id ?? null;
    if (id) used.add(id);
    return id;
  });
}
