/**
 * 長い動画の場面の切り抜き (VideoSceneFile の mp4) と表紙の縮小画像を、ギャラリーで見せるために
 * 非公開の R2 バケット (R2_VIDEO_BUCKET_NAME。動画の再生用コピーと同じ) へ写す。
 * docs/video-scenes-design.md「ギャラリーで切り抜きを見せる」
 *
 * 切り抜きは場面ワーカーが H.264 / AAC・長い辺 1280 以下・faststart で作っているので、作り直さずにそのまま写す。
 * Drive から手元に落として R2 に PUT する。Vercel の関数は通らない (Fast Origin Transfer に課金されない)。
 * 置いた key は VideoSceneFile.playbackKey に書く。ギャラリーは、切り抜きが 1 本でも写っている動画を切り抜きに開いて並べる。
 *
 * Usage:
 *   pnpm cli:scene-clips                   # 下見 (= --dry-run): 写すファイルの数と大きさを数えるだけ。Drive も R2 も DB も触らない
 *   pnpm cli:scene-clips --apply           # 写して VideoSceneFile.playbackKey を書く
 *     --asset <id>       この動画だけ
 *     --limit N          最大 N ファイル
 *     --concurrency N    同時に写す数 (既定 3)
 *     --retry-failed     写せなかった (playbackError のある) ものもやり直す
 *
 * 対象はギャラリーに出る動画 (坂井新奈の人物タグとサムネイルがある) の、分析を終えた場面の切り抜きだけ。
 * 顔認識の絞り込みはギャラリーで切り替えられるので、対象を絞るのには使わない。
 *
 * 要るもの: DIRECT_URL、Drive の認証 (GOOGLE_*。drive.readonly で足りる)、--apply では R2_* と R2_VIDEO_BUCKET_NAME
 */
import { mkdtemp, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { prismaInternal } from "@/lib/db";
import { downloadDriveFileToPath } from "@/lib/drive";
import { sceneClips, sceneCopyKey } from "@/lib/gallery/scene-clips";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { headPlaybackObject, isVideoPlaybackConfigured, uploadPlaybackFile, videoPlaybackBucket } from "@/lib/r2/videos";

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const RETRY_FAILED = argv.includes("--retry-failed");
function argValue(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
function intArg(name: string, fallback: number): number {
  const raw = argValue(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`${name} には 1 以上の整数を渡す (${raw})`);
    process.exit(1);
  }
  return n;
}
const ONLY_ASSET = argValue("--asset");
const LIMIT = intArg("--limit", Number.POSITIVE_INFINITY);
const CONCURRENCY = intArg("--concurrency", 3);
/** 切り抜きは 1 本 90 秒前後・平均 5 MB。これを超えるものは何かがおかしいので写さない */
const MAX_BYTES = 200 * 1024 * 1024;

let aborted = false;

interface FileRow {
  id: string;
  slot: string;
  storageKey: string | null;
  mimeType: string;
  fileSize: number | null;
  playbackKey: string | null;
  playbackError: string | null;
}

class PermanentError extends Error {}

function driveStatus(err: unknown): number {
  const e = err as { status?: number; code?: number | string };
  return Number(e.status ?? e.code);
}

/** 認証切れ・流量制限・5xx・通信の失敗は記録せずに次回へ回す (prepare-video-playback と同じ線引き) */
function isTransientDriveError(err: unknown): boolean {
  const status = driveStatus(err);
  return !Number.isFinite(status) || status === 400 || status === 401 || status === 403 || status === 429 || status >= 500;
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type Outcome = { kind: "uploaded" | "reused"; bytes: number } | { kind: "failed" | "retry"; reason: string };

async function copyOne(f: FileRow, work: string): Promise<Outcome> {
  const key = sceneCopyKey(f);
  const existing = await headPlaybackObject(key);
  if (existing !== null && existing > 0) {
    await prismaInternal.videoSceneFile.update({
      where: { id: f.id },
      data: { playbackKey: key, playbackAt: new Date(), playbackError: null },
    });
    return { kind: "reused", bytes: existing };
  }
  const path = join(work, f.id);
  try {
    if (!f.storageKey) throw new PermanentError("Drive のファイル ID が無い");
    if (f.fileSize !== null && f.fileSize > MAX_BYTES) throw new PermanentError(`大きすぎる (${mb(f.fileSize)})`);
    try {
      await downloadDriveFileToPath(f.storageKey, path);
    } catch (err) {
      if (isTransientDriveError(err)) return { kind: "retry", reason: `Drive: ${(err as Error).message}` };
      throw new PermanentError(`Drive: ${(err as Error).message}`);
    }
    const { size } = await stat(path);
    if (size === 0) throw new PermanentError("Drive のファイルが空");
    if (size > MAX_BYTES) throw new PermanentError(`大きすぎる (${mb(size)})`);
    await uploadPlaybackFile(key, path, f.mimeType);
    await prismaInternal.videoSceneFile.update({
      where: { id: f.id },
      data: { playbackKey: key, playbackAt: new Date(), playbackError: null },
    });
    return { kind: "uploaded", bytes: size };
  } catch (err) {
    if (!(err instanceof PermanentError)) throw err;
    if (aborted) return { kind: "retry", reason: "中断" };
    await prismaInternal.videoSceneFile.update({
      where: { id: f.id },
      data: { playbackAt: new Date(), playbackError: err.message.slice(0, 500) },
    });
    return { kind: "failed", reason: err.message };
  } finally {
    await rm(path, { force: true });
  }
}

async function main() {
  if (!process.env.DIRECT_URL?.trim()) {
    throw new Error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
  }
  if (APPLY) {
    const hasDriveAuth =
      !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN) ||
      !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!hasDriveAuth) throw new Error("Drive の認証情報がありません (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN)");
    if (!isVideoPlaybackConfigured()) {
      throw new Error("R2 の再生用バケットが未設定です (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_VIDEO_BUCKET_NAME)");
    }
  }

  // 分析は 1 本の動画に 1 件 (失敗のやり直しで増えたら新しいものを使う。ギャラリーと同じ)
  const tasks = await prismaInternal.videoSceneTask.findMany({
    where: {
      kind: "analyze",
      status: "ready",
      asset: {
        kind: "video",
        thumbnailUrl: { not: null },
        entities: { some: { entityId: NINA_ENTITY_ID } },
        ...(ONLY_ASSET ? { id: ONLY_ASSET } : {}),
      },
    },
    orderBy: { createdAt: "desc" },
    select: {
      assetId: true,
      result: true,
      files: {
        select: { id: true, slot: true, storageKey: true, mimeType: true, fileSize: true, playbackKey: true, playbackError: true },
      },
    },
  });
  const seen = new Set<string>();
  const targets: FileRow[] = [];
  let videos = 0;
  for (const t of tasks) {
    if (seen.has(t.assetId)) continue;
    seen.add(t.assetId);
    const byId = new Map(t.files.map((f) => [f.id, f]));
    const clips = sceneClips(t.result, t.files);
    if (clips.length > 0) videos++;
    for (const c of clips) {
      for (const ref of [c.clip, c.poster]) {
        const f = ref && byId.get(ref.id);
        if (!f || f.playbackKey || (f.playbackError && !RETRY_FAILED)) continue;
        targets.push(f);
      }
    }
  }
  const picked = Number.isFinite(LIMIT) ? targets.slice(0, LIMIT) : targets;
  const bytes = picked.reduce((n, f) => n + (f.fileSize ?? 0), 0);
  const clipCount = picked.filter((f) => f.mimeType === "video/mp4").length;
  console.log(
    `${APPLY ? "実行" : "下見"}: 切り抜きのある動画 ${videos} 本・写すファイル ${picked.length} (切り抜き ${clipCount}・表紙 ${picked.length - clipCount})・` +
      `${(bytes / 1e9).toFixed(2)} GB` + (APPLY ? ` → バケット ${videoPlaybackBucket()}` : "")
  );
  if (!APPLY || picked.length === 0) return;

  const work = await mkdtemp(join(tmpdir(), "akashic-scene-clips-"));
  const onSignal = (signal: NodeJS.Signals) => {
    if (aborted) return;
    aborted = true;
    process.exitCode = signal === "SIGINT" ? 130 : 143;
    console.log(`\n中断しました (${signal}。写し終えた分は残る。もう一度流すと続きから)`);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const counts = { uploaded: 0, reused: 0, failed: 0, retry: 0 };
  let uploadedBytes = 0;
  let next = 0;
  try {
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, picked.length) }, async () => {
        while (!aborted && next < picked.length) {
          const f = picked[next++];
          const r = await copyOne(f, work);
          counts[r.kind]++;
          if (r.kind === "uploaded") uploadedBytes += r.bytes;
          if (r.kind === "failed" || r.kind === "retry") console.log(`${r.kind === "failed" ? "失敗" : "次回"} ${f.id}: ${r.reason}`);
        }
      })
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  console.log(
    `終わり: 写した ${counts.uploaded} (${mb(uploadedBytes)})・置き済み ${counts.reused}・失敗 ${counts.failed}・次回 ${counts.retry}`
  );
}

main()
  .catch((err) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prismaInternal.$disconnect());
