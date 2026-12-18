/**
 * 動画の再生用コピー (720p・faststart の H.264 / AAC mp4) を作り、非公開の R2 バケットに置く。
 * docs/video-playback-design.md
 *
 * Drive の元動画を手元に落とし、手元の ffmpeg で変換して R2 に上げる。Vercel の関数は通らない。
 * 対象は Drive 上の大きさが 100 MB 以下の動画だけ (番組・ライブなどの長尺は Drive で再生する)。
 * `--gallery` / `--audio` では坂井新奈のトークの音声も置く (AAC はそのまま m4a に詰め直す。`audio/` の下)。
 * 置いた key は Asset.playbackKey に書く。key は元動画の SHA-256 で決まるので、やり直しても重複しない
 * (既に置いてあれば変換せずに書くだけ)。
 *
 * Usage:
 *   pnpm cli:video-playback                    # 下見 (= --dry-run): 対象を数え、先頭 3 本を実際に落として変換し、大きさを見せる。上げない・書かない
 *   pnpm cli:video-playback --apply            # 変換して R2 に置き、Asset.playbackKey を書く
 *     --gallery          ギャラリーに出る動画 (坂井新奈が紐づき、サムネイルがある) と、坂井新奈のトークの音声だけ
 *     --audio            坂井新奈のトークの音声だけ (スライドショーの「音声も流す」。下の talkAudioWhere)
 *     --limit N          最大 N 本 (下見で変換を試す本数の既定は 3)
 *     --asset <id>       この 1 本だけ
 *     --concurrency N    同時に処理する本数 (既定 2)
 *     --retry-failed     作れなかった (playbackError のある) ものもやり直す
 *     --count-only       下見で変換を試さず、数えるだけ
 *     --heartbeat        終わったら /status にハートビート (worker.video_playback) を送る。sekai の毎日の timer が付ける
 *
 * 要るもの: ffmpeg / ffprobe (libx264 入り。FFMPEG_PATH / FFPROBE_PATH で差し替え可)、DIRECT_URL、
 * Drive の認証 (GOOGLE_*。読むだけなので drive.readonly で足りる)、--apply では R2_* と R2_VIDEO_BUCKET_NAME、
 * --heartbeat では DATABASE_URL (Job は非保護テーブルで、素の prisma で書く)
 */
import { spawn } from "child_process";
import { mkdtemp, rm, stat } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { ClearanceLevel, Prisma } from "@prisma/client";
import { prisma, prismaInternal } from "@/lib/db";
import { downloadDriveFileToPath, getDriveFileMeta } from "@/lib/drive";
import { AUTHOR_ROLE_LABEL, NINA_ENTITY_ID } from "@/lib/nina";
import {
  headPlaybackObject,
  isVideoPlaybackConfigured,
  playbackKeyFor,
  uploadPlaybackFile,
  videoPlaybackBucket,
} from "@/lib/r2/videos";
import { recordJobRun } from "@/lib/status/jobs";
import { VIDEO_PLAYBACK_JOB_KEY, VIDEO_PLAYBACK_JOB_NAME } from "@/lib/status/types";
import {
  PLAYBACK_MAX_SOURCE_BYTES,
  decideAudioPlan,
  decidePlan,
  ffmpegArgs,
  ffmpegAudioArgs,
  parseProbe,
} from "@/lib/video-playback/plan";

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const COUNT_ONLY = argv.includes("--count-only");
const GALLERY = argv.includes("--gallery");
const AUDIO_ONLY = argv.includes("--audio");
const RETRY_FAILED = argv.includes("--retry-failed");
const HEARTBEAT = argv.includes("--heartbeat");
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

/** Ctrl-C を押した・systemd が止めた。途中の 1 本は失敗として書かずに次回へ回す */
let aborted = false;

type Target = {
  id: string;
  kind: "video" | "audio";
  title: string;
  storageKey: string;
  sha256: string | null;
  fileSize: number | null;
  classification: ClearanceLevel;
};

/** /status はログインした全員に見えるので、ハートビートの件数は internal 以下の動画だけで数える (docs/status-design.md) */
const STATUS_VISIBLE: ReadonlySet<ClearanceLevel> = new Set<ClearanceLevel>(["public", "internal"]);

/** 止めるときに子へも届くシグナル。これで終わった ffmpeg は動画のせいではない */
const STOP_SIGNALS: ReadonlySet<string> = new Set(["SIGINT", "SIGTERM", "SIGHUP"]);

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code, signal) => {
      // Ctrl-C / systemd の停止は子の ffmpeg にも届く。止められたのは動画のせいではないので、失敗として記録しない
      // (親より先に子の終了を受け取ることがあるので、aborted だけでなくシグナルの種類でも見る)
      if (aborted || (signal && STOP_SIGNALS.has(signal))) reject(new Error(`${cmd} が止められた (${signal ?? "中断"})`));
      // メモリの上限で殺された (SIGKILL)・落ちた (SIGSEGV など) ものは、その動画の失敗として記録する
      // (次回扱いにすると毎日同じ動画で殺され続ける)
      else if (signal) resolve({ code: 1, stdout, stderr: `${stderr}\n${cmd} がシグナル ${signal} で終了した` });
      else resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** 作り直しても直らない失敗 (記録して次からは外す)。それ以外の throw は一時的な失敗として記録しない */
class PermanentError extends Error {}

function driveStatus(err: unknown): number {
  const e = err as { status?: number; code?: number | string };
  return Number(e.status ?? e.code);
}

function isTransientDriveError(err: unknown): boolean {
  const status = driveStatus(err);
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
 * 坂井新奈のトークの音声 (スライドショーの「音声も流す」)。坂井新奈が書き手 (author) で、タグ「トーク」があり、
 * 文字起こしが空でないもの。文字起こしは 15 分 cron (docs/transcribe-design.md) が入れるので、新しいトークは
 * 文字起こしの後の毎日の実行で入る。声の入っていないトーク (2026-01-03 の 1 件。Whisper が無音の決まり文句しか
 * 返さない) を外すため、文字起こしの無いものは置かない。ラジオ番組 (タグ「ラジオ」、ほかのメンバーとの番組全体) は
 * 書き手が付かないので入らない
 */
function talkAudioWhere(): Prisma.AssetWhereInput {
  return {
    kind: "audio",
    AND: [
      { entities: { some: { entityId: NINA_ENTITY_ID, roleLabel: AUTHOR_ROLE_LABEL } } },
      { entities: { some: { entity: { type: "tag", canonicalName: "トーク" } } } },
      { texts: { some: { textType: "transcript", content: { not: "" } } } },
    ],
  };
}

/**
 * 対象の条件。`withPlayback` が false なら playbackKey / playbackError で絞らない
 * (本番にまだ列が無いうちに下見するため。そのときは作り済みのものも数える)
 */
function targetWhere(withPlayback: boolean): Prisma.AssetWhereInput {
  const galleryVideo: Prisma.AssetWhereInput = {
    kind: "video",
    thumbnailUrl: { not: null },
    entities: { some: { entityId: NINA_ENTITY_ID } },
  };
  const kinds: Prisma.AssetWhereInput = AUDIO_ONLY
    ? talkAudioWhere()
    : GALLERY
      ? { OR: [galleryVideo, talkAudioWhere()] }
      : { kind: "video" };
  return {
    ...kinds,
    storageProvider: "gdrive",
    storageKey: { not: null },
    // 大きさの分からない動画は Drive に問い合わせると全部 100 MB 超だった (2026-12 時点 221 本)。対象にしない
    fileSize: { lte: PLAYBACK_MAX_SOURCE_BYTES },
    ...(withPlayback ? { playbackKey: null, ...(RETRY_FAILED ? {} : { playbackError: null }) } : {}),
    ...(ONLY_ASSET ? { id: ONLY_ASSET } : {}),
  };
}

type Outcome =
  | { kind: "uploaded"; bytes: number; plan: string }
  | { kind: "reused"; bytes: number }
  | { kind: "previewed"; bytes: number; plan: string }
  | { kind: "failed"; reason: string }
  | { kind: "retry"; reason: string; auth?: boolean };

/** 1 本ぶん。apply でなければ R2 にも DB にも触らない */
async function processOne(t: Target, work: string): Promise<Outcome> {
  const key = playbackKeyFor(t, t.kind);
  const audio = t.kind === "audio";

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
      if (isTransientDriveError(err)) return driveRetry(err);
      throw new PermanentError(`Drive: ${(err as Error).message}`);
    }
    if (!meta || meta.trashed) throw new PermanentError("Drive にファイルがない");
    if (meta.size !== null && meta.size > PLAYBACK_MAX_SOURCE_BYTES) throw new PermanentError(`100 MB 超 (${mb(meta.size)})`);

    const input = join(dir, "source");
    const output = join(dir, audio ? "playback.m4a" : "playback.mp4");
    try {
      await downloadDriveFileToPath(t.storageKey, input);
    } catch (err) {
      if (isTransientDriveError(err)) return driveRetry(err);
      throw new PermanentError(`Drive: ${(err as Error).message}`);
    }

    const probe = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", input]);
    if (probe.code !== 0) throw new PermanentError(`ffprobe: ${probe.stderr.trim().slice(0, 200)}`);
    const probed = parseProbe(JSON.parse(probe.stdout || "{}"));
    const plan = audio ? decideAudioPlan(probed) : decidePlan(probed);
    if (plan.kind === "skip") throw new PermanentError(plan.reason);
    const args = audio ? ffmpegAudioArgs : ffmpegArgs;

    let enc = await run(FFMPEG, args(plan, input, output));
    let planLabel = plan.kind === "copy" ? "詰め直し" : `作り直し (${plan.reason})`;
    if (enc.code !== 0 && plan.kind === "copy") {
      // 詰め直しで落ちる (壊れたタイムスタンプなど) ものは作り直しで救う
      enc = await run(FFMPEG, args({ kind: "transcode", reason: "詰め直しに失敗" }, input, output));
      planLabel = "作り直し (詰め直しに失敗)";
    }
    if (enc.code !== 0) throw new PermanentError(`ffmpeg: ${enc.stderr.trim().slice(-300)}`);
    const { size } = await stat(output);
    if (size === 0) throw new PermanentError("ffmpeg の出力が空");

    if (!APPLY) return { kind: "previewed", bytes: size, plan: `${planLabel} 元 ${mb(meta.size ?? t.fileSize ?? 0)}` };

    await uploadPlaybackFile(key, output, audio ? "audio/mp4" : "video/mp4");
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

/** Drive の一時的な失敗。400 / 401 は認証 (refresh token の失効など) で、全部の動画が同じ理由で止まる */
function driveRetry(err: unknown): Outcome {
  const status = driveStatus(err);
  return { kind: "retry", reason: `Drive: ${(err as Error).message}`, auth: status === 400 || status === 401 };
}

/** 毎日の timer から 1 日 1 回送る。3 日 (×3) 成功が無ければ /status が途絶として error にする */
const HEARTBEAT_INTERVAL_SEC = 86_400;

async function reportHeartbeat(status: "ok" | "error", message: string, count: number, startedAt: number) {
  if (!HEARTBEAT) return;
  try {
    await recordJobRun(VIDEO_PLAYBACK_JOB_KEY, {
      status,
      message: message.slice(0, 2000),
      count,
      durationMs: Date.now() - startedAt,
      intervalSec: HEARTBEAT_INTERVAL_SEC,
      name: VIDEO_PLAYBACK_JOB_NAME,
    });
  } catch (err) {
    // 送れなくても本体の結果は変えない (途絶は 3 日後に /status が拾う)
    console.error("ハートビートを送れませんでした:", (err as Error).message);
  }
}

/**
 * 戻り値は「置いた・使い回した」本数と、/status に載せる要約。
 * Drive の認証で止まって 1 本も進まなければ error。流量制限など個々の動画の一時的な失敗は ok のまま次回へ回す
 * (ずっと 403 のファイルが 1 本あるだけで毎日 error にしない)
 */
async function main(): Promise<{ status: "ok" | "error"; message: string; count: number }> {
  if (HEARTBEAT && (!APPLY || !process.env.DATABASE_URL?.trim())) {
    // ハートビートを送れないので、ここだけは送らずに止める
    console.error("--heartbeat は --apply と DATABASE_URL が要る");
    process.exit(1);
  }
  // 以下の設定漏れは throw して、--heartbeat なら理由を /status に送る
  if (!process.env.DIRECT_URL?.trim()) {
    throw new Error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
  }
  // 認証が無いと getDriveFileMeta が null を返し、全部「Drive にファイルがない」と記録してしまう
  const hasDriveAuth =
    !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN) ||
    !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!hasDriveAuth) {
    throw new Error("Drive の認証情報がありません (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN)");
  }
  if (APPLY && !isVideoPlaybackConfigured()) {
    throw new Error("R2 の再生用バケットが未設定です (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_VIDEO_BUCKET_NAME)");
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
      `${((agg._sum.durationSec ?? 0) / 3600).toFixed(1)} 時間` +
      `${AUDIO_ONLY ? " (トークの音声だけ)" : GALLERY ? " (ギャラリーに出る動画とトークの音声)" : ""}` +
      (APPLY ? ` → バケット ${videoPlaybackBucket()}` : "")
  );
  if (!APPLY && COUNT_ONLY) return { status: "ok", message: "数えるだけ", count: 0 };

  await checkTools();
  const rows = await prismaInternal.asset.findMany({
    where,
    orderBy: [{ canonicalDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: Number.isFinite(LIMIT) ? LIMIT : undefined,
    select: { id: true, kind: true, title: true, storageKey: true, sha256: true, fileSize: true, classification: true },
  });
  const targets = rows
    .filter((r) => !!r.storageKey && (r.kind === "video" || r.kind === "audio"))
    .map((r) => ({ ...r, kind: r.kind as Target["kind"], storageKey: r.storageKey! }));

  const work = await mkdtemp(join(tmpdir(), "akashic-playback-"));
  const cleanup = () => rm(work, { recursive: true, force: true });
  // SIGTERM は systemd の stop / 時間切れ。どちらも Ctrl-C と同じく、途中の 1 本は記録せずに次回へ回す
  let stoppedBy = null as NodeJS.Signals | null;
  // ここでは止めない。今の 1 本 (子の ffmpeg も同じシグナルで止まる) を次回に回し、集計とハートビートを送ってから終わる
  // (systemd は TimeoutStopSec の 90 秒後に SIGKILL する)
  const onSignal = (signal: NodeJS.Signals) => {
    if (aborted) return;
    aborted = true;
    stoppedBy = signal;
    process.exitCode = signal === "SIGINT" ? 130 : 143;
    console.log(`\n中断しました (${signal}。置き終えた分は残る。もう一度流すと続きから)`);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const tally = { uploaded: 0, reused: 0, previewed: 0, failed: 0, retry: 0, outBytes: 0, inBytes: 0 };
  /** /status に出す件数 (internal 以下だけ) */
  const visible = { uploaded: 0, reused: 0, failed: 0, retry: 0 };
  let authRetry = 0;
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
      if (o.kind !== "previewed" && STATUS_VISIBLE.has(t.classification)) visible[o.kind]++;
      if (o.kind === "retry" && o.auth) authRetry++;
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
  const summary =
    `置いた ${tally.uploaded} / 使い回し ${tally.reused} / 下見 ${tally.previewed} / ` +
    `作れない ${tally.failed} / 次回 ${tally.retry}・出力 ${mb(tally.outBytes)}${ratio}`;
  console.log(`終わり (${min} 分): ${summary}`);
  if (!APPLY) console.log("下見のみ。R2 には上げず、DB にも書いていない。--apply で実行する");
  // 「作れない」は動画のせい (記録して次から外す) なので ok。Drive の認証切れで 1 本も進まなかったら error
  const progressed = tally.uploaded + tally.reused;
  const stuck = authRetry > 0 && progressed === 0;
  const message =
    (stuck ? "Drive の認証で止まった。" : "") +
    (stoppedBy ? `途中で止めた (${stoppedBy})。` : "") +
    `置いた ${visible.uploaded} / 使い回し ${visible.reused} / 作れない ${visible.failed} / 次回 ${visible.retry} (internal 以下の本数)`;
  return { status: stuck ? "error" : "ok", message, count: visible.uploaded + visible.reused };
}

const startedAt = Date.now();
main()
  .then(async (r) => {
    await reportHeartbeat(r.status, r.message, r.count, startedAt);
    if (r.status === "error") process.exitCode = 1;
  })
  .catch(async (error) => {
    console.error(error);
    await reportHeartbeat("error", String((error as Error)?.message ?? error), 0, startedAt);
    process.exitCode = 1;
  })
  .finally(() => Promise.all([prismaInternal.$disconnect(), prisma.$disconnect()]));
