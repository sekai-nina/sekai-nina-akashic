/**
 * 1 曲ずつに切ったライブの動画 (docs/live-songs.md) の、目録の形と計算。DB も R2 も触らない純粋関数で、画面とサーバーの両方が使う
 */
import { z } from "zod";
import { normalizeSongTitle } from "@/lib/songs/normalize";

/** 画面に渡す 1 曲。置き場所 (key) は渡さず、期限つきの URL だけ */
export interface LiveSongClipView {
  id: string;
  date: string;
  label: string;
  position: number;
  title: string;
  /** 元の全編の動画のアセットと、その中でのファイルの頭 (秒) */
  videoAssetId: string | null;
  startSec: number;
  durationSec: number;
  /** 曲の頭と終わり (ファイルの頭からの秒) */
  headSec: number;
  endSec: number;
  /** 頭か終わりを人がまだ確かめていない */
  needsCheck: boolean;
  url: string | null;
  sizeBytes: number;
}

/** 曲の頭より前が、これより長ければ「曲の前から」を出す */
export const LEAD_IN_SEC = 20;
/** 曲の頭の、少し前から始める */
export const PRE_ROLL_SEC = 1;
/** 曲の長さとして短すぎるもの (頭と終わりの取り違え) は保存しない */
export const MIN_SONG_SEC = 5;

const seconds = z.number().min(0).max(24 * 3600);

export const SongClipManifestSchema = z
  .object({
    /** `Live.id` */
    live: z.string().min(1),
    clips: z
      .array(
        z
          .object({
            date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            label: z.string().max(100).default(""),
            /** その公演のセトリの、何番目か (0 から) */
            position: z.number().int().min(0).max(200),
            title: z.string().trim().min(1).max(100),
            /** 元の全編の動画のアセットの id */
            video: z.string().min(1),
            /** 目録のファイルから見た、切り出した mp4 の場所 */
            file: z.string().min(1),
            /** 全編の頭からの秒: ファイルの頭・曲の頭・曲の終わり */
            startSec: seconds,
            headSec: seconds,
            endSec: seconds,
            unsure: z.boolean().default(false),
          })
          .strict()
      )
      .min(1)
      .max(500),
  })
  .strict();

export type SongClipManifest = z.infer<typeof SongClipManifestSchema>;
export type ManifestClip = SongClipManifest["clips"][number];

interface SetlistPlace {
  date: string;
  label: string;
  setlist: { position: number; songId: string; title: string }[];
}

const nameOf = (c: Pick<ManifestClip, "date" | "position" | "title">) => `${c.date} ${c.position + 1} 曲目「${c.title}」`;

/** 目録とセトリだけで分かるおかしい所 */
export function manifestProblems(m: SongClipManifest, performances: SetlistPlace[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of m.clips) {
    const row = performances.find((p) => p.date === c.date && p.label === c.label)?.setlist.find((s) => s.position === c.position);
    if (!row) out.push(`${nameOf(c)}: セトリにありません`);
    else if (normalizeSongTitle(row.title) !== normalizeSongTitle(c.title)) out.push(`${nameOf(c)}: セトリでは「${row.title}」です`);
    if (c.headSec < c.startSec) out.push(`${nameOf(c)}: 曲の頭がファイルの頭より前です`);
    if (c.endSec - c.headSec < MIN_SONG_SEC) out.push(`${nameOf(c)}: 曲の終わりが頭より前か、短すぎます`);
    const key = `${c.date} ${c.label} ${c.position}`;
    if (seen.has(key)) out.push(`${nameOf(c)}: 目録に 2 つあります`);
    seen.add(key);
  }
  return out;
}

/** 非公開バケットでの置き場所。中身 (SHA-256) が変わると名前も変わるので、切り直しても古いものがブラウザに残らない */
export const songClipKey = (liveId: string, c: Pick<ManifestClip, "date" | "position">, sha256: string) =>
  `live-songs/${liveId}/${c.date}-${String(c.position + 1).padStart(2, "0")}-${sha256.slice(0, 16)}.mp4`;

/** 端末に保存するときのファイル名。並べたときに公演・曲順の順になる */
export function songClipFileName(c: { live: string; date: string; label: string; position: number; title: string }): string {
  const name = [c.date, c.live, c.label, String(c.position + 1).padStart(2, "0"), c.title].filter(Boolean).join(" ");
  // Windows・iPhone の「ファイル」で使えない字は全角にする。長すぎる名前は保存に失敗する (日本語は 1 字 3 バイト・上限 255)
  const safe = name.replace(/[\\/:*?"<>|]/g, (x) => String.fromCharCode(x.charCodeAt(0) + 0xfee0)).replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  return `${[...safe].slice(0, 80).join("").trim()}.mp4`;
}

/** 目録の時刻 (全編の頭から) を、ファイルの頭からのミリ秒にする。ファイルの外には出さない */
export function clipTimes(c: Pick<ManifestClip, "startSec" | "headSec" | "endSec">, durationMs: number) {
  const ms = (sec: number) => Math.round((sec - c.startSec) * 1000);
  return { startMs: Math.round(c.startSec * 1000), headMs: ms(c.headSec), endMs: Math.min(durationMs, ms(c.endSec)) };
}

/** 画面で直した頭と終わりの、おかしい所。よければ null */
export function rangeProblem(r: { headMs: number; endMs: number }, durationMs: number): string | null {
  if (r.headMs < 0 || r.endMs > durationMs) return "動画の外は選べません";
  if (r.endMs - r.headMs < MIN_SONG_SEC * 1000) return `曲の終わりは、頭より ${MIN_SONG_SEC} 秒以上あとにしてください`;
  return null;
}

/**
 * セトリの行に、切った動画を合わせる。セトリは保存のたびに作り直されて曲順もずれうるので、同じ公演の同じ曲で合わせ、
 * 2 回披露した曲は曲順の近いものから取る。返す並びは `setlist` と同じで、動画の無い曲は null
 */
export function clipsForSetlist<T extends { position: number; title: string }>(setlist: { position: number; title: string }[], clips: T[]): (T | null)[] {
  const left = [...clips];
  return setlist.map((s) => {
    const same = left.filter((c) => normalizeSongTitle(c.title) === normalizeSongTitle(s.title));
    if (same.length === 0) return null;
    const best = same.reduce((a, b) => (Math.abs(b.position - s.position) < Math.abs(a.position - s.position) ? b : a));
    left.splice(left.indexOf(best), 1);
    return best;
  });
}
