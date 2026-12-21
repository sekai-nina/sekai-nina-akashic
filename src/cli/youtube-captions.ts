/**
 * YouTube の字幕を取り、時刻つきの字幕 (VideoCaption) に入れる。
 * 対象は YouTube の URL を出どころに持つアセットのうち、字幕がまだ無いもの。
 * 手動の日本語字幕があればそれ (source=youtube)、無ければ日本語の自動字幕 (youtube_auto)。
 * どちらも無い・動画が見られないものは error を付けて残す (Whisper に回す候補)。
 *
 * 動画は落とさない (字幕の JSON だけ。1 本数十〜数百 KB)。手元の yt-dlp を使う。
 *
 * Usage:
 *   pnpm cli:youtube-captions                         # 下見 (対象の数だけ。書き込まない)
 *   pnpm cli:youtube-captions --probe 20              # 下見 + 20 本の字幕の有無を YouTube に聞く (書き込まない)
 *   pnpm cli:youtube-captions --apply --video <ID>    # その YouTube 動画の字幕だけ入れる (試し)
 *   pnpm cli:youtube-captions --apply --limit 50      # 50 本ぶん入れる
 *   pnpm cli:youtube-captions --apply --retry-errors  # 前に取れなかったものも、もう一度
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { prismaInternal } from "@/lib/db";
import { captionText, parseJson3, type CaptionSegment } from "@/lib/video/captions";
import { youtubeId } from "@/lib/video/watch";

const run = promisify(execFile);
const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const RETRY = argv.includes("--retry-errors");
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const LIMIT = Number(arg("--limit") ?? 0) || Infinity;
const PROBE = Number(arg("--probe") ?? 0);
const ONLY = arg("--video");

type Track = { source: "youtube" | "youtube_auto"; lang: string; auto: boolean };
type Probe = { ok: true; track: Track | null; duration: number | null } | { ok: false; error: string };

/** yt-dlp で動画の情報を取り、日本語の字幕の在りかを決める */
async function probe(id: string): Promise<Probe> {
  try {
    const { stdout } = await run("yt-dlp", ["-J", "--skip-download", "--no-warnings", `https://www.youtube.com/watch?v=${id}`], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
    });
    const j = JSON.parse(stdout) as {
      duration?: number;
      language?: string | null;
      subtitles?: Record<string, unknown>;
      automatic_captions?: Record<string, unknown>;
    };
    const manual = Object.keys(j.subtitles ?? {}).filter((k) => k === "ja" || k.startsWith("ja-"));
    const auto = Object.keys(j.automatic_captions ?? {});
    let track: Track | null = null;
    if (manual.length) track = { source: "youtube", lang: manual.includes("ja") ? "ja" : manual[0], auto: false };
    else if (auto.includes("ja-orig")) track = { source: "youtube_auto", lang: "ja-orig", auto: true };
    // 元の言語が日本語のときだけ。違えば "ja" は機械翻訳
    else if (auto.includes("ja") && j.language === "ja") track = { source: "youtube_auto", lang: "ja", auto: true };
    return { ok: true, track, duration: j.duration ?? null };
  } catch (e) {
    const msg = (e as { stderr?: string }).stderr?.trim().split("\n").pop() ?? String(e);
    return { ok: false, error: `動画が見られない: ${msg.slice(0, 300)}` };
  }
}

/** 字幕の json3 を落として行に直す */
async function download(id: string, track: Track): Promise<CaptionSegment[]> {
  const dir = await mkdtemp(join(tmpdir(), "yt-caption-"));
  try {
    await run(
      "yt-dlp",
      [
        "--skip-download",
        track.auto ? "--write-auto-subs" : "--write-subs",
        "--sub-langs",
        track.lang,
        "--sub-format",
        "json3",
        "--no-warnings",
        "-o",
        join(dir, "%(id)s.%(ext)s"),
        `https://www.youtube.com/watch?v=${id}`,
      ],
      { timeout: 180_000 }
    );
    const file = (await readdir(dir)).find((f) => f.endsWith(".json3"));
    if (!file) return [];
    return parseJson3(JSON.parse(await readFile(join(dir, file), "utf8")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  if (!process.env.DIRECT_URL?.trim()) {
    console.error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
    process.exit(1);
  }
  const records = await prismaInternal.sourceRecord.findMany({
    where: {
      OR: [{ url: { contains: "youtube.com" } }, { url: { contains: "youtu.be" } }],
      asset: RETRY ? { OR: [{ videoCaption: null }, { videoCaption: { error: { not: null } } }] } : { videoCaption: null },
    },
    select: { assetId: true, url: true },
  });
  // YouTube の動画 ID ごとにまとめる (同じ動画を指すアセットは 1 回の取得で全部に入れる)
  const byVideo = new Map<string, Set<string>>();
  for (const r of records) {
    const id = youtubeId(r.url);
    if (!id || (ONLY && id !== ONLY)) continue;
    if (!byVideo.has(id)) byVideo.set(id, new Set());
    byVideo.get(id)!.add(r.assetId);
  }
  const assets = [...byVideo.values()].reduce((n, s) => n + s.size, 0);
  console.log(`対象: YouTube の動画 ${byVideo.size} 本 (アセット ${assets} 件)`);

  if (!APPLY) {
    const sample = [...byVideo.keys()].slice(0, PROBE);
    const tally = { youtube: 0, youtube_auto: 0, none: 0, error: 0 };
    for (const id of sample) {
      const p = await probe(id);
      const kind = !p.ok ? "error" : p.track ? p.track.source : "none";
      tally[kind]++;
      console.log(`  ${id}: ${kind}${p.ok ? ` (${p.duration ?? "?"} 秒)` : ` ${p.error}`}`);
    }
    if (sample.length) console.log(`試し ${sample.length} 本: 手動 ${tally.youtube} / 自動 ${tally.youtube_auto} / 字幕なし ${tally.none} / 見られない ${tally.error}`);
    console.log("下見のみ。--apply で書き込む");
    return;
  }

  let done = 0;
  const tally = { youtube: 0, youtube_auto: 0, failed: 0 };
  for (const [id, assetIds] of byVideo) {
    if (done >= LIMIT) break;
    done++;
    const p = await probe(id);
    let row: { source: "youtube" | "youtube_auto"; segments: CaptionSegment[]; error: string | null };
    if (!p.ok) row = { source: "youtube_auto", segments: [], error: p.error };
    else if (!p.track) row = { source: "youtube_auto", segments: [], error: "YouTube に日本語の字幕が無い" };
    else {
      try {
        const segments = await download(id, p.track);
        row = { source: p.track.source, segments, error: segments.length ? null : "字幕が空だった" };
      } catch (e) {
        row = { source: p.track.source, segments: [], error: `字幕を落とせなかった: ${String(e).slice(0, 300)}` };
      }
    }
    if (row.error) tally.failed++;
    else tally[row.source]++;
    const data = { source: row.source, language: "ja", segments: row.segments, text: captionText(row.segments), error: row.error };
    await prismaInternal.$transaction(
      [...assetIds].map((assetId) =>
        prismaInternal.videoCaption.upsert({ where: { assetId }, create: { assetId, ...data }, update: data })
      )
    );
    console.log(`${done}. ${id} → ${row.error ?? `${row.source} ${row.segments.length} 行`} (アセット ${assetIds.size} 件)`);
  }
  console.log(`入れた: 手動 ${tally.youtube} / 自動 ${tally.youtube_auto} / 取れない ${tally.failed}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prismaInternal.$disconnect());
