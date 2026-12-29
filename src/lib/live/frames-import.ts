/**
 * ライブ映像のコマの登録 (`pnpm cli:live-frames`。docs/live-frames.md) の、目録の形と計算。DB も R2 も触らない
 */
import { z } from "zod";

const ratio = z.number().min(0).max(1);

export const FrameManifestSchema = z
  .object({
    /** `Live.id` */
    live: z.string().min(1),
    /** 公演日 → その日の録画のアセットの id */
    videos: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.string().min(1)),
    frames: z
      .array(
        z
          .object({
            date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            /** 目録のファイルから見た、1080p のコマの場所 */
            file: z.string().min(1),
            /** 録画の頭からの秒 */
            atSec: z.number().min(0),
            song: z.string().trim().max(100).default(""),
            /** 衣装の番号 (1 から) */
            outfit: z.number().int().min(1).max(99),
            /** 本人の確認に自信が無い (閉じた欄に出す) */
            unsure: z.boolean().default(false),
            /** 本人の顔の枠 (割合)。切り抜く範囲はここから決める */
            box: z.tuple([z.number(), z.number(), z.number(), z.number()]),
            /** 切り抜く範囲を手で決めたいとき (割合) */
            rect: z.object({ x: ratio, y: ratio, w: ratio, h: ratio }).strict().optional(),
          })
          .strict()
      )
      .min(1)
      .max(300),
  })
  .strict();

export type FrameManifest = z.infer<typeof FrameManifestSchema>;
export type ManifestFrame = FrameManifest["frames"][number];

/** 切り抜く範囲 (割合)。頭の少し上から足元まで。幅は高さの 0.66 倍で、顔を中央に置く */
export function cropAround(box: ManifestFrame["box"], width: number, height: number): { x: number; y: number; w: number; h: number } {
  const [x1, y1, x2, y2] = [box[0] * width, box[1] * height, box[2] * width, box[3] * height];
  const face = y2 - y1;
  const top = Math.max(0, y1 - 0.9 * face);
  const bottom = Math.min(height, y2 + 7.6 * face);
  const w = Math.min(width, (bottom - top) * 0.66);
  const left = Math.max(0, Math.min(width - w, (x1 + x2) / 2 - w / 2));
  return { x: left / width, y: top / height, w: w / width, h: (bottom - top) / height };
}

export const frameAtMs = (f: Pick<ManifestFrame, "atSec">) => Math.round(f.atSec * 1000);

/** 非公開バケットでの置き場所。日付と時刻で決まるので、流し直しても増えない */
export function frameKeys(liveId: string, f: Pick<ManifestFrame, "date" | "atSec">): { cropKey: string; fullKey: string } {
  const base = `live-frames/${liveId}/${f.date}-${frameAtMs(f)}`;
  return { cropKey: `${base}-crop.webp`, fullKey: `${base}-full.webp` };
}

/** 目録の中だけで分かるおかしい所 */
export function manifestProblems(m: FrameManifest, performanceDates: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const f of m.frames) {
    const at = `${f.date} ${f.atSec} 秒`;
    if (!performanceDates.includes(f.date)) out.push(`${at}: このライブの公演日ではありません`);
    if (!m.videos[f.date]) out.push(`${at}: videos にその日の録画がありません`);
    const key = `${f.date}:${frameAtMs(f)}`;
    if (seen.has(key)) out.push(`${at}: 同じ時刻のコマが 2 つあります`);
    seen.add(key);
  }
  const outfits = [...new Set(m.frames.map((f) => f.outfit))].sort((a, b) => a - b);
  if (outfits.some((n, i) => n !== i + 1)) out.push(`衣装の番号が 1 から続いていません: ${outfits.join(", ")}`);
  return [...new Set(out)];
}
