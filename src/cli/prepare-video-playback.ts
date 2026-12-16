/**
 * 動画の再生用コピー (720p・faststart の H.264 / AAC mp4) を作り、非公開の R2 バケットに置く。
 * docs/video-playback-design.md
 *
 * Drive の元動画を手元に落とし、手元の ffmpeg で変換して R2 に上げる。Vercel の関数は通らない。
 * 対象は Drive 上の大きさが 100 MB 以下の動画だけ (番組・ライブなどの長尺は Drive で再生する)。
 * 置いた key は Asset.playbackKey に書く。key は元動画の SHA-256 で決まるので、やり直しても重複しない
 * (既に置いてあれば変換せずに書くだけ)。
 *
 * Usage:
 *   pnpm cli:video-playback                    # 下見 (= --dry-run): 対象を数え、先頭 3 本を実際に落として変換し、大きさを見せる。上げない・書かない
 *   pnpm cli:video-playback --apply            # 変換して R2 に置き、Asset.playbackKey を書く
 *     --gallery          ギャラリーに出る動画 (坂井新奈が紐づき、サムネイルがある) だけ
 *     --limit N          最大 N 本 (下見で変換を試す本数の既定は 3)
 *     --asset <id>       この 1 本だけ
 *     --concurrency N    同時に処理する本数 (既定 2)
 *     --retry-failed     作れなかった (playbackError のある) ものもやり直す
 *     --count-only       下見で変換を試さず、数えるだけ
 *
 * 要るもの: ffmpeg / ffprobe (libx264 入り。FFMPEG_PATH / FFPROBE_PATH で差し替え可)、DIRECT_URL、
 * Drive の認証 (GOOGLE_*)、--apply では R2_* と R2_VIDEO_BUCKET_NAME
 */
import { spawn } from "child_process";
import { mkdtemp, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { Prisma } from "@prisma/client";
import { prismaInternal } from "@/lib/db";
import { downloadDriveFileToPath, getDriveFileMeta } from "@/lib/drive";
import { NINA_ENTITY_ID } from "@/lib/nina";
import {
  headPlaybackObject,
  isVideoPlaybackConfigured,
  playbackKeyFor,
  uploadPlaybackFile,
  videoPlaybackBucket,
} from "@/lib/r2/videos";
import { PLAYBACK_MAX_SOURCE_BYTES, decidePlan, ffmpegArgs, parseProbe } from "@/lib/video-playback/plan";

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const COUNT_ONLY = argv.includes("--count-only");
const GALLERY = argv.includes("--gallery");
const RETRY_FAILED = argv.includes("--retry-failed");
function argValue(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
/** 1 以上の整数。読めなければ止める (NaN のまま進むと上限なしで全部回る・1 本も回らない) */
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
const LIMIT = intArg("--limit", APPLY ? Number.POSITIVE_INFINITY : 3);
const ONLY_ASSET = argValue("--asset");
const CONCURRENCY = intArg("--concurrency", 2);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

/** Ctrl-C を押した。途中の 1 本は失敗として書かずに次回へ回す */
let aborted = false;

type Target = { id: string; title: string; storageKey: string; sha256: string | null; fileSize: number | null };

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code, signal) => {
      // Ctrl-C は子の ffmpeg にも届く。止められたのは動画のせいではないので、失敗として記録しない
      if (signal || aborted) reject(new Error(`${cmd} が止められた (${signal ?? "中断"})`));
      else resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** 作り直しても直らない失敗 (記録して次からは外す)。それ以外の throw は一時的な失敗として記録しない */
class PermanentError extends Error {}

function isTransientDriveError(err: unknown): boolean {
  const e = err as { status?: number; code?: number | string };
  const status = Number(e.status ?? e.code);
  // 400 / 401 は認証 (refresh token の失効など)、403 は Drive の流量制限 (userRateLimitExceeded) でも返る。
  // どれも動画のせいではないので記録しない。記録するのは 404 などファイル側の失敗だけ
  return !Number.isFinite(status) || status === 400 || status === 401 || status === 403 || status === 429 || status >= 500;
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function checkTools() {
  const f = await run(FFMPEG, ["-hide_banner", "-encoders"]).catch(() => null);
  if (!f || f.code !== 0) throw new Error(`ffmpeg が動きません (${FFMPEG})`);
  if (!/libx264/.test(f.stdout)) throw new Error("ffmpeg に libx264 が入っていません");
  const p = await run(FFPROBE, ["-version"]).catch(() => null);
  if (!p || p.code !== 0) throw new Error(`ffprobe が動きません (${FFPROBE})`);
}

/**
 * 対象の条件。`withPlayback` が false なら playbackKey / playbackError で絞らない
 * (本番にまだ列が無いうちに下見するため。そのときは作り済みのものも数える)
 */
function targetWhere(withPlayback: boolean): Prisma.AssetWhereInput {
  return {
    kind: "video",
    storageProvider: "gdrive",
    storageKey: { not: null },
    // 大きさの分からない動画は Drive に問い合わせると全部 100 MB 超だった (2026-12 時点 221 本)。対象にしない
    fileSize: { lte: PLAYBACK_MAX_SOURCE_BYTES },
    ...(withPlayback ? { playbackKey: null, ...(RETRY_FAILED ? {} : { playbackError: null }) } : {}),
    ...(GALLERY ? { thumbnailUrl: { not: null }, entities: { some: { entityId: NINA_ENTITY_ID } } } : {}),
    ...(ONLY_ASSET ? { id: ONLY_ASSET } : {}),
  };
}

type Outcome =
  | { kind: "uploaded"; bytes: number; plan: string }
  | { kind: "reused"; bytes: number }
  | { kind: "previewed"; bytes: number; plan: string }
  | { kind: "failed"; reason: string }
  | { kind: "retry"; reason: string };

/** 1 本ぶん。apply でなければ R2 にも DB にも触らない */
async function processOne(t: Target, work: string): Promise<Outcome> {
  const key = playbackKeyFor(t);

  if (APPLY) {
    // 同じ中身の動画を前に置いた (別のアセット・前回の途中で DB だけ書けなかった) なら書くだけ
    const existing = await headPlaybackObject(key);
    if (existing !== null && existing > 0) {
      await prismaInternal.asset.update({
        where: { id: t.id },
        data: { playbackKey: key, playbackAt: new Date(), playbackError: null },
      });
      return { kind: "reused", bytes: existing };
    }
  }

  const dir = await mkdtemp(join(work, "a-"));
  try {
    let meta;
    try {
      meta = await getDriveFileMeta(t.storageKey);
    } catch (err) {
      if (isTransientDriveError(err)) return { kind: "retry", reason: `Drive: ${(err as Error).message}` };
      throw new PermanentError(`Drive: ${(err as Error).message}`);
    }
    if (!meta || meta.trashed) throw new PermanentError("Drive にファイルがない");
    if (meta.size !== null && meta.size > PLAYBACK_MAX_SOURCE_BYTES) throw new PermanentError(`100 MB 超 (${mb(meta.size)})`);

    const input = join(dir, "source");
    const output = join(dir, "playback.mp4");
    try {
      await downloadDriveFileToPath(t.storageKey, input);
    } catch (err) {
      if (isTransientDriveError(err)) return { kind: "retry", reason: `Drive: ${(err as Error).message}` };
      throw new PermanentError(`Drive: ${(err as Error).message}`);
    }

    const probe = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", input]);
    if (probe.code !== 0) throw new PermanentError(`ffprobe: ${probe.stderr.trim().slice(0, 200)}`);
    const plan = decidePlan(parseProbe(JSON.parse(probe.stdout || "{}")));
    if (plan.kind === "skip") throw new PermanentError(plan.reason);

    let enc = await run(FFMPEG, ffmpegArgs(plan, input, output));
    let planLabel = plan.kind === "copy" ? "詰め直し" : `作り直し (${plan.reason})`;
    if (enc.code !== 0 && plan.kind === "copy") {
      // 詰め直しで落ちる (壊れたタイムスタンプなど) ものは作り直しで救う
      enc = await run(FFMPEG, ffmpegArgs({ kind: "transcode", reason: "詰め直しに失敗" }, input, output));
      planLabel = "作り直し (詰め直しに失敗)";
    }
    if (enc.code !== 0) throw new PermanentError(`ffmpeg: ${enc.stderr.trim().slice(-300)}`);
    const { size } = await stat(output);
    if (size === 0) throw new PermanentError("ffmpeg の出力が空");

    if (!APPLY) return { kind: "previewed", bytes: size, plan: `${planLabel} 元 ${mb(meta.size ?? t.fileSize ?? 0)}` };

    await uploadPlaybackFile(key, output);
    await prismaInternal.asset.update({
      where: { id: t.id },
      data: { playbackKey: key, playbackAt: new Date(), playbackError: null },
    });
    return { kind: "uploaded", bytes: size, plan: planLabel };
  } catch (err) {
    if (!(err instanceof PermanentError)) throw err;
    if (aborted) return { kind: "retry", reason: "中断" };
    if (APPLY) {
      await prismaInternal.asset.update({
        where: { id: t.id },
        data: { playbackAt: new Date(), playbackError: err.message.slice(0, 500) },
      });
    }
    return { kind: "failed", reason: err.message };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  if (!process.env.DIRECT_URL?.trim()) {
    console.error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
    process.exit(1);
  }
  // 認証が無いと getDriveFileMeta が null を返し、全部「Drive にファイルがない」と記録してしまう
  const hasDriveAuth =
    !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN) ||
    !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!hasDriveAuth) {
    console.error("Drive の認証情報がありません (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN)");
    process.exit(1);
  }
  if (APPLY && !isVideoPlaybackConfigured()) {
    console.error("R2 の再生用バケットが未設定です (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_VIDEO_BUCKET_NAME)");
    process.exit(1);
  }

  let where = targetWhere(true);
  const aggregate = (w: Prisma.AssetWhereInput) =>
    prismaInternal.asset.aggregate({ where: w, _count: { _all: true }, _sum: { fileSize: true, durationSec: true } });
  let agg;
  try {
    agg = await aggregate(where);
  } catch (err) {
    // P2022: 列が無い = マイグレーション 20261217000000_asset_playback_copy をまだ当てていない
    if (APPLY || (err as { code?: string }).code !== "P2022") throw err;
    console.log("※ DB に playbackKey の列がまだ無い (マイグレーション前)。作り済みかどうかで絞らずに数える");
    where = targetWhere(false);
    agg = await aggregate(where);
  }
  console.log(
    `${APPLY ? "実行" : "下見"}: 対象 ${agg._count._all} 本・元動画 ${(Number(agg._sum.fileSize ?? 0) / 1e9).toFixed(2)} GB・` +
      `${((agg._sum.durationSec ?? 0) / 3600).toFixed(1)} 時間${GALLERY ? " (ギャラリーに出るものだけ)" : ""}` +
      (APPLY ? ` → バケット ${videoPlaybackBucket()}` : "")
  );
  if (!APPLY && COUNT_ONLY) return;

  await checkTools();
  const rows = await prismaInternal.asset.findMany({
    where,
    orderBy: [{ canonicalDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: Number.isFinite(LIMIT) ? LIMIT : undefined,
    select: { id: true, title: true, storageKey: true, sha256: true, fileSize: true },
  });
  const targets = rows.filter((r): r is Target => !!r.storageKey);

  const work = await mkdtemp(join(tmpdir(), "akashic-playback-"));
  const cleanup = () => rm(work, { recursive: true, force: true });
  process.once("SIGINT", () => {
    aborted = true;
    console.log("\n中断しました (置き終えた分は残る。もう一度流すと続きから)");
    void cleanup().finally(() => process.exit(130));
  });

  const tally = { uploaded: 0, reused: 0, previewed: 0, failed: 0, retry: 0, outBytes: 0, inBytes: 0 };
  let next = 0;
  let done = 0;
  const started = Date.now();
  async function worker() {
    while (next < targets.length && !aborted) {
      const t = targets[next++];
      let o: Outcome;
      try {
        o = await processOne(t, work);
      } catch (err) {
        o = { kind: "retry", reason: (err as Error).message };
      }
      done++;
      tally[o.kind]++;
      if ("bytes" in o) {
        tally.outBytes += o.bytes;
        tally.inBytes += t.fileSize ?? 0;
      }
      const head = `[${done}/${targets.length}] ${t.id} ${t.title.slice(0, 30)}`;
      if (o.kind === "uploaded" || o.kind === "previewed") console.log(`${head} → ${mb(o.bytes)} ${o.plan}`);
      else if (o.kind === "reused") console.log(`${head} → 置いてあるものを使う (${mb(o.bytes)})`);
      else console.log(`${head} → ${o.kind === "failed" ? "作れない" : "次回"}: ${o.reason}`);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
  } finally {
    await cleanup();
  }

  const min = ((Date.now() - started) / 60000).toFixed(1);
  const ratio = tally.inBytes ? ` (元の ${((tally.outBytes / tally.inBytes) * 100).toFixed(0)}%)` : "";
  console.log(
    `終わり (${min} 分): 置いた ${tally.uploaded} / 使い回し ${tally.reused} / 下見 ${tally.previewed} / ` +
      `作れない ${tally.failed} / 次回 ${tally.retry}・出力 ${mb(tally.outBytes)}${ratio}`
  );
  if (!APPLY) console.log("下見のみ。R2 には上げず、DB にも書いていない。--apply で実行する");
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prismaInternal.$disconnect());
