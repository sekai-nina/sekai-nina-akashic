/**
 * スライドショーを PC で流すときの大きい画像 (長い辺 1920px の webp) を作り、非公開の再生用バケットに置く。
 * docs/video-playback-design.md「スライドショー」
 *
 * 公開バケットのサムネイル (640px) は PC のフルスクリーンでは引き伸ばされてぼやける。Drive の原寸は Vercel の関数が
 * 中継する (Fast Origin Transfer に課金される) ので使わず、手元で作って R2 に置き、ブラウザが署名付き URL で直接読む。
 * 置いたかどうかは DB に持たない。R2 に無いものだけ作るので、何度流しても続きからになる。
 *
 * 対象はギャラリーに出る画像 (坂井新奈が紐づき、サムネイルがあり、Drive にあるもの)。
 *
 * Usage:
 *   pnpm cli:large-images                  # 下見: 対象を数え、先頭 3 枚を実際に作って大きさを見せる。上げない
 *   pnpm cli:large-images --apply          # R2 に無いものを作って置く
 *     --limit N          最大 N 枚 (下見の既定は 3)
 *     --asset <id>       この 1 枚だけ
 *     --concurrency N    同時に処理する枚数 (既定 3)
 *     --count-only       数えるだけ (R2 に有るかは見ない)
 *
 * 要るもの: DIRECT_URL、Drive の認証 (GOOGLE_*。drive.readonly で足りる)、R2_* と R2_VIDEO_BUCKET_NAME
 */
import type { Prisma } from "@prisma/client";
import { prismaInternal } from "@/lib/db";
import { downloadFromDrive } from "@/lib/drive";
import { NINA_ENTITY_ID } from "@/lib/nina";
import {
  headPlaybackObject,
  isVideoPlaybackConfigured,
  largeImageKey,
  uploadPlaybackBuffer,
  videoPlaybackBucket,
} from "@/lib/r2/videos";
import { makeLargeImage } from "@/lib/thumbnails";

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const COUNT_ONLY = argv.includes("--count-only");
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
const LIMIT = intArg("--limit", APPLY ? Number.POSITIVE_INFINITY : 3);
const ONLY_ASSET = argValue("--asset");
const CONCURRENCY = intArg("--concurrency", 3);
/** 1 枚の Drive の読み込みを打ち切る長さ (固まった 1 枚で全体を止めない) */
const DOWNLOAD_TIMEOUT_MS = 120_000;

let aborted = false;

function targetWhere(): Prisma.AssetWhereInput {
  return {
    kind: "image",
    storageProvider: "gdrive",
    storageKey: { not: null },
    thumbnailUrl: { not: null },
    entities: { some: { entityId: NINA_ENTITY_ID } },
    ...(ONLY_ASSET ? { id: ONLY_ASSET } : {}),
  };
}

type Outcome =
  | { kind: "uploaded"; bytes: number; size: string }
  | { kind: "exists" }
  | { kind: "previewed"; bytes: number; size: string }
  | { kind: "failed"; reason: string };

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

async function processOne(t: { id: string; storageKey: string }): Promise<Outcome> {
  const key = largeImageKey(t.id);
  if (APPLY) {
    const existing = await headPlaybackObject(key);
    if (existing !== null && existing > 0) return { kind: "exists" };
  }
  let source: Buffer | null;
  try {
    source = await downloadFromDrive(t.storageKey, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
  } catch (err) {
    return { kind: "failed", reason: `Drive: ${(err as Error).message}` };
  }
  if (!source || source.length === 0) return { kind: "failed", reason: "Drive から読めない" };
  let out;
  try {
    out = await makeLargeImage(source);
  } catch (err) {
    return { kind: "failed", reason: `変換: ${(err as Error).message}` };
  }
  const size = `${out.width}x${out.height}`;
  if (!APPLY) return { kind: "previewed", bytes: out.data.length, size };
  await uploadPlaybackBuffer(key, out.data, "image/webp");
  return { kind: "uploaded", bytes: out.data.length, size };
}

async function main() {
  if (!process.env.DIRECT_URL?.trim()) {
    throw new Error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
  }
  const hasDriveAuth =
    !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN) ||
    !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!hasDriveAuth) throw new Error("Drive の認証情報がありません (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN)");
  if (APPLY && !isVideoPlaybackConfigured()) {
    throw new Error("R2 の再生用バケットが未設定です (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_VIDEO_BUCKET_NAME)");
  }

  const agg = await prismaInternal.asset.aggregate({ where: targetWhere(), _count: { _all: true }, _sum: { fileSize: true } });
  console.log(
    `${APPLY ? "実行" : "下見"}: 対象 ${agg._count._all} 枚・元画像 ${(Number(agg._sum.fileSize ?? 0) / 1e9).toFixed(2)} GB` +
      (APPLY ? ` → バケット ${videoPlaybackBucket()} (R2 に有るものは飛ばす)` : "")
  );
  if (COUNT_ONLY) return;

  const rows = await prismaInternal.asset.findMany({
    where: targetWhere(),
    orderBy: [{ canonicalDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: Number.isFinite(LIMIT) ? LIMIT : undefined,
    select: { id: true, title: true, storageKey: true },
  });

  process.once("SIGINT", () => {
    aborted = true;
    console.log("\n中断しました (置き終えた分は残る。もう一度流すと続きから)");
  });
  process.once("SIGTERM", () => {
    aborted = true;
  });

  const tally = { uploaded: 0, exists: 0, previewed: 0, failed: 0, bytes: 0 };
  let next = 0;
  let done = 0;
  const started = Date.now();
  async function worker() {
    while (next < rows.length && !aborted) {
      const r = rows[next++];
      let o: Outcome;
      try {
        o = await processOne({ id: r.id, storageKey: r.storageKey! });
      } catch (err) {
        o = { kind: "failed", reason: (err as Error).message };
      }
      done++;
      tally[o.kind]++;
      if ("bytes" in o) tally.bytes += o.bytes;
      // 置いた・有ったものは 100 枚ごとにだけ出す (4,000 枚の行で埋めない)
      const head = `[${done}/${rows.length}] ${r.id} ${r.title.slice(0, 30)}`;
      if (o.kind === "failed") console.log(`${head} → 作れない: ${o.reason}`);
      else if (o.kind === "previewed") console.log(`${head} → ${o.size} ${mb(o.bytes)}`);
      else if (done % 100 === 0) {
        const min = (Date.now() - started) / 60000;
        console.log(`${head} … 置いた ${tally.uploaded} / 有った ${tally.exists} / 作れない ${tally.failed}・${mb(tally.bytes)}・${min.toFixed(1)} 分`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));

  const min = ((Date.now() - started) / 60000).toFixed(1);
  console.log(
    `終わり (${min} 分): 置いた ${tally.uploaded} / 有った ${tally.exists} / 下見 ${tally.previewed} / 作れない ${tally.failed}・出力 ${mb(tally.bytes)}`
  );
  if (!APPLY) console.log("下見のみ。R2 には上げていない。--apply で実行する");
  if (aborted) process.exitCode = 130;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prismaInternal.$disconnect());
