/**
 * YouTube の字幕 (VideoCaption) の待ち行列と保存。
 * sakura の字幕ワーカー (`workers/youtube-captions/`) が 1 時間おきに「字幕がまだの YouTube 動画」を聞き、
 * yt-dlp で字幕の JSON (json3) だけを取って送り返す。動画は落とさない。
 *
 * - 対象: 出どころの URL が YouTube のアセット。字幕がまだ無いもの、または取れなかった (error) もの
 * - 取れなかったものは、最初の試みから 14 日のあいだ 1 日おきに試し直す (上げたばかりの動画は自動字幕が遅れて付く)
 * - 書くのは、字幕が無いか取れなかったアセットだけ (人が入れた・Whisper の字幕は上書きしない)
 */
import { Prisma } from "@prisma/client";
import { prismaInternal } from "@/lib/db";
import type { ClearanceLevel } from "@prisma/client";
import { classificationFilterSql } from "@/lib/classification";
import { captionText, parseJson3 } from "@/lib/video/captions";
import { youtubeId } from "@/lib/video/watch";

export const CAPTION_WORKER_PERMISSION = "caption_worker";
/** 字幕ワーカーがハートビートを送れるジョブ (`/api/v1/jobs/<key>/runs`) */
export const CAPTION_WORKER_JOB = "youtube-captions.worker";

const RETRY_AFTER_MS = 20 * 60 * 60 * 1000;
const RETRY_FOR_MS = 14 * 24 * 60 * 60 * 1000;
const YT_URL = "(youtube\\.com|youtu\\.be)/";

export type PendingYoutubeCaption = { youtubeId: string; assetIds: string[] };

/** YouTube の URL を持つアセットと、その字幕の状態。SourceRecord は 16 万行ほどで、URL の正規表現は全件を読む (1 時間に 1 回) */
async function youtubeRecords(clearance: ClearanceLevel, onlyVideo?: string) {
  return prismaInternal.$queryRaw<{ assetId: string; url: string; error: string | null; createdAt: Date | null; updatedAt: Date | null; has: boolean }[]>`
    SELECT s."assetId", s.url, c.error, c."createdAt", c."updatedAt", (c.id IS NOT NULL) AS has
    FROM "SourceRecord" s
    JOIN "Asset" a ON a.id = s."assetId"
    LEFT JOIN "VideoCaption" c ON c."assetId" = a.id
    WHERE s.url ~* ${YT_URL}
      ${onlyVideo ? Prisma.sql`AND s.url LIKE ${`%${onlyVideo}%`}` : Prisma.empty}
      AND ${classificationFilterSql(clearance, "a")}`;
}

/** 字幕を取りに行く YouTube 動画 (動画 ID ごとに、入れる先のアセット) */
export async function listPendingYoutubeCaptions(clearance: ClearanceLevel, limit: number, now = new Date()): Promise<PendingYoutubeCaption[]> {
  const rows = await youtubeRecords(clearance);
  const byVideo = new Map<string, Set<string>>();
  for (const r of rows) {
    const due =
      !r.has ||
      (r.error != null &&
        r.updatedAt != null &&
        r.createdAt != null &&
        now.getTime() - r.updatedAt.getTime() >= RETRY_AFTER_MS &&
        now.getTime() - r.createdAt.getTime() <= RETRY_FOR_MS);
    const id = due ? youtubeId(r.url) : null;
    if (!id) continue;
    if (!byVideo.has(id)) byVideo.set(id, new Set());
    byVideo.get(id)!.add(r.assetId);
  }
  return [...byVideo].slice(0, limit).map(([id, s]) => ({ youtubeId: id, assetIds: [...s] }));
}

export type YoutubeCaptionInput =
  | { source: "youtube" | "youtube_auto"; json3: unknown }
  | { error: string };

/**
 * その YouTube 動画を出どころに持つアセットへ字幕を入れる。字幕が無いか取れなかったアセットだけに書く。
 * 戻り値は書いたアセットの数と行数
 */
export async function saveYoutubeCaption(clearance: ClearanceLevel, id: string, input: YoutubeCaptionInput): Promise<{ written: number; segments: number }> {
  const rows = await youtubeRecords(clearance, id);
  const targets = [...new Set(rows.filter((r) => youtubeId(r.url) === id && (!r.has || r.error != null)).map((r) => r.assetId))];
  if (!targets.length) return { written: 0, segments: 0 };
  const segments = "json3" in input ? parseJson3(input.json3) : [];
  const error = "error" in input ? input.error.slice(0, 500) : segments.length ? null : "字幕が空だった";
  const data = {
    source: "source" in input ? input.source : ("youtube_auto" as const),
    language: "ja",
    segments,
    text: captionText(segments),
    error,
  };
  await prismaInternal.$transaction(
    targets.map((assetId) =>
      prismaInternal.videoCaption.upsert({ where: { assetId }, create: { assetId, ...data }, update: data })
    )
  );
  return { written: targets.length, segments: segments.length };
}
