/**
 * 1 曲ずつに切ったライブの動画を登録する (docs/live-songs.md)。既定は下見で、`--apply` を付けたときだけ書く。
 *
 * 動画は非公開バケット (R2_VIDEO_BUCKET_NAME) の `live-songs/<ライブ>/` に置き、行は `LiveSongClip` にだけ足す。
 * アセット・企画・記事・セトリには触らない。もうある曲は飛ばすので、途中で止まったら同じ目録で流し直す。
 * 切り直した曲は `--replace` で入れ替える (人が直した頭と終わりも、目録の時刻に戻る)。
 *
 * Usage:
 *   pnpm cli:live-songs <目録.json>            # 下見 (全ファイルの先頭が読めるかも確かめる)
 *   pnpm cli:live-songs <目録.json> --apply    # 登録
 *   pnpm cli:live-songs <目録.json> --replace [--apply]  # もうある曲も入れ替える
 */
import "dotenv/config";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createReadStream, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { mapWithConcurrency } from "@/lib/async";
import { accessibleClassifications } from "@/lib/classification";
import { prismaInternal } from "@/lib/db";
import { clipTimes, manifestProblems, songClipKey, SongClipManifestSchema } from "@/lib/live/song-clips";
import { headPlaybackObject, isVideoPlaybackConfigured, uploadPlaybackFile } from "@/lib/r2/videos";

const run = promisify(execFile);
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const replace = args.includes("--replace");
const path = args.find((a) => !a.startsWith("--"));

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** 長さと、ブラウザで再生できる形か。先頭のコマが壊れた mp4 (docs/live-songs.md) も、ここで落とす */
async function probe(file: string): Promise<{ durationMs: number; problem: string | null }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_name,pix_fmt", "-of", "json", file]);
  const info = JSON.parse(stdout) as { format: { duration: string }; streams: { codec_name: string; pix_fmt?: string }[] };
  const codecs = info.streams.map((s) => s.codec_name).sort().join("+");
  const { stderr } = await run("ffmpeg", ["-v", "error", "-t", "2", "-i", file, "-f", "null", "-"]);
  const head = readHead(file);
  const problem =
    codecs !== "aac+h264" || info.streams.some((s) => s.pix_fmt && s.pix_fmt !== "yuv420p")
      ? `H.264 (yuv420p) + AAC ではありません: ${codecs}`
      : stderr.trim()
        ? `先頭のコマが読めません: ${stderr.trim().split("\n")[0]}`
        : head.indexOf("moov") < 0
          ? "目次 (moov) が先頭にありません (-movflags +faststart で作り直す)"
          : null;
  return { durationMs: Math.round(Number(info.format.duration) * 1000), problem };
}

/** 目次が動画の中身より先にあるか見るのに要る分だけ */
function readHead(file: string): Buffer {
  const fd = openSync(file, "r");
  const buf = Buffer.alloc(64);
  readSync(fd, buf, 0, 64, 0);
  closeSync(fd);
  return buf;
}

async function main() {
  if (!path) fail("目録の JSON を渡してください: pnpm cli:live-songs <目録.json> [--apply]");
  if (!process.env.DIRECT_URL) fail("DIRECT_URL が未設定です (RLS で無言の 0 行になるのを避けるため、要る)");
  const parsed = SongClipManifestSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) fail(`目録の形が違います\n${parsed.error.issues.slice(0, 10).map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  const m = parsed.data;
  const fileOf = (c: { file: string }) => resolve(dirname(path), c.file);

  const live = await prismaInternal.live.findUnique({
    where: { id: m.live },
    select: {
      id: true, name: true, classification: true,
      performances: { select: { date: true, label: true, setlist: { select: { position: true, songId: true, song: { select: { title: true } } } } } },
      songClips: { select: { id: true, date: true, label: true, position: true } },
    },
  });
  if (!live) fail(`ライブが見つかりません: ${m.live}`);
  const performances = live.performances.map((p) => ({ ...p, setlist: p.setlist.map((s) => ({ position: s.position, songId: s.songId, title: s.song.title })) }));

  const problems = manifestProblems(m, performances);
  for (const c of m.clips) if (!existsSync(fileOf(c))) problems.push(`ファイルがありません: ${c.file}`);
  const ids = [...new Set(m.clips.map((c) => c.video))];
  const videos = await prismaInternal.asset.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, classification: true } });
  for (const id of ids) {
    const v = videos.find((a) => a.id === id);
    if (!v || v.kind !== "video") problems.push(`元の動画のアセットが見つかりません: ${id}`);
    else if (!accessibleClassifications(live.classification).includes(v.classification)) problems.push(`元の動画の機密がライブより高い: ${id}`);
  }
  if (problems.length > 0) fail(problems.map((p) => `- ${p}`).join("\n"));

  const placeOf = (c: { date: string; label: string; position: number }) => `${c.date} ${c.label} ${c.position}`;
  const already = new Map(live.songClips.map((c) => [placeOf(c), c.id]));
  const todo = m.clips.filter((c) => replace || !already.has(placeOf(c)));
  const ready = await mapWithConcurrency(todo, 3, async (c) => {
    const file = fileOf(c);
    const { durationMs, problem } = await probe(file);
    // 別の範囲で切ったファイルと取り違えると、終わりが動画の外に出る
    const short = (c.endSec - c.startSec) * 1000 > durationMs + 500 ? "動画が曲の終わりより短い" : null;
    return { c, file, sizeBytes: statSync(file).size, durationMs, problem: problem ?? short, ...clipTimes(c, durationMs) };
  });
  const broken = ready.filter((r) => r.problem);
  if (broken.length > 0) fail(broken.map((r) => `- ${r.c.file}: ${r.problem}`).join("\n"));

  console.log(`${live.name} (${live.id})`);
  for (const r of ready) {
    const sec = (ms: number) => (ms / 1000).toFixed(1).padStart(6);
    console.log(`  ${r.c.date} ${String(r.c.position + 1).padStart(2)} ${(r.sizeBytes / 1e6).toFixed(0).padStart(4)} MB 頭 ${sec(r.headMs)} 終 ${sec(r.endMs)} / ${sec(r.durationMs)} 秒${r.c.unsure ? " 要確認" : ""}${already.has(placeOf(r.c)) ? " 入れ替え" : ""}  ${r.c.title}`);
  }
  const bytes = ready.reduce((n, r) => n + r.sizeBytes, 0);
  console.log(`入れる ${ready.length} 曲 ${(bytes / 1e9).toFixed(2)} GB / もう入っている ${m.clips.length - todo.length} 曲`);
  if (!apply) return console.log("下見です。登録するには --apply を付けてください");
  if (!isVideoPlaybackConfigured()) fail("非公開バケットの設定 (R2_VIDEO_BUCKET_NAME など) がありません");

  // 1 曲ごとに、動画を置いて大きさを確かめてから行を足す (動画の無い行を作らない)
  await mapWithConcurrency(ready, 2, async (r) => {
    const key = songClipKey(live.id, r.c, await sha256(r.file));
    if ((await headPlaybackObject(key)) !== r.sizeBytes) await uploadPlaybackFile(key, r.file);
    const put = await headPlaybackObject(key);
    if (put !== r.sizeBytes) throw new Error(`置いた大きさが違います: ${r.c.file} (${put} / ${r.sizeBytes})`);
    const songId = performances.find((p) => p.date === r.c.date && p.label === r.c.label)!.setlist.find((s) => s.position === r.c.position)!.songId;
    const data = {
      songId, title: r.c.title, videoAssetId: r.c.video, startMs: r.startMs, key, sizeBytes: r.sizeBytes, durationMs: r.durationMs,
      headMs: r.headMs, endMs: r.endMs, unsure: r.c.unsure, checkedAt: null,
    };
    const id = already.get(placeOf(r.c));
    if (id) await prismaInternal.liveSongClip.update({ where: { id }, data });
    else await prismaInternal.liveSongClip.create({ data: { liveId: live.id, date: r.c.date, label: r.c.label, position: r.c.position, ...data } });
    console.log(`  置いた: ${r.c.date} ${r.c.position + 1} ${r.c.title}`);
  });
  console.log(`登録しました: ${ready.length} 曲 ${(bytes / 1e9).toFixed(2)} GB`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prismaInternal.$disconnect());
