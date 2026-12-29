/**
 * ライブ映像の衣装のコマを登録する (docs/live-frames.md)。既定は下見で、`--apply` を付けたときだけ書く。
 *
 * 画像は非公開バケット (R2_VIDEO_BUCKET_NAME) の `live-frames/<ライブ>/` に置き、行は `LiveFrame` にだけ足す。
 * アセット・企画・記事には触らない。途中で止まったら、同じ目録で `--add` を付けて流し直す
 * (画像は同じ場所に置き直し、行はまだ無い分だけ足す)。
 *
 * Usage:
 *   pnpm cli:live-frames <目録.json>                  # 下見
 *   pnpm cli:live-frames <目録.json> --apply          # 登録
 *   pnpm cli:live-frames <目録.json> --add [--apply]  # もうコマがあるライブに足す
 */
import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import sharp from "sharp";
import { mapWithConcurrency } from "@/lib/async";
import { accessibleClassifications } from "@/lib/classification";
import { prismaInternal } from "@/lib/db";
import { cropAround, frameAtMs, FrameManifestSchema, frameKeys, manifestProblems } from "@/lib/live/frames-import";
import { frameThumbKey } from "@/lib/live/frames";
import { toPixelRect } from "@/lib/meetgreet/crop";
import { isVideoPlaybackConfigured, uploadPlaybackBuffer } from "@/lib/r2/videos";

/** 一覧用の幅。画面では 1 枚 170px ほど (高精細の画面で 2 倍) */
const THUMB_WIDTH = 340;

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const add = args.includes("--add");
const path = args.find((a) => !a.startsWith("--"));

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  if (!path) fail("目録の JSON を渡してください: pnpm cli:live-frames <目録.json> [--add] [--apply]");
  if (!process.env.DIRECT_URL) fail("DIRECT_URL が未設定です (RLS で無言の 0 行になるのを避けるため、要る)");
  const parsed = FrameManifestSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) fail(`目録の形が違います\n${parsed.error.issues.slice(0, 10).map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  const m = parsed.data;
  const fileOf = (f: { file: string }) => resolve(dirname(path), f.file);

  const live = await prismaInternal.live.findUnique({
    where: { id: m.live },
    select: { id: true, name: true, classification: true, performances: { select: { date: true } }, _count: { select: { frames: true } } },
  });
  if (!live) fail(`ライブが見つかりません: ${m.live}`);
  // スケッチを作るときに外部の AI へ送る画像なので、送れない機密のライブには入れない
  if (!accessibleClassifications("internal").includes(live.classification)) fail("機密レベルが高いライブには入れられません");
  if (live._count.frames > 0 && !add) fail(`もう ${live._count.frames} 枚入っています。足すなら --add を付けてください`);

  const problems = manifestProblems(m, live.performances.map((p) => p.date));
  for (const f of m.frames) if (!existsSync(fileOf(f))) problems.push(`ファイルがありません: ${f.file}`);
  const ids = [...new Set(Object.values(m.videos))];
  const videos = await prismaInternal.asset.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, classification: true } });
  for (const id of ids) {
    const v = videos.find((a) => a.id === id);
    if (!v || v.kind !== "video") problems.push(`録画のアセットが見つかりません: ${id}`);
    else if (!accessibleClassifications(live.classification).includes(v.classification)) problems.push(`録画の機密がライブより高い: ${id}`);
  }
  if (problems.length > 0) fail(problems.map((p) => `- ${p}`).join("\n"));

  const existing = await prismaInternal.liveFrame.findMany({ where: { liveId: live.id }, select: { date: true, atMs: true, sortOrder: true } });
  const already = new Set(existing.map((f) => `${f.date}:${f.atMs}`));
  // 足すときは、もうあるコマの後ろに並べる (最初に選ばれる 2 枚を変えない)
  const from = Math.max(-1, ...existing.map((f) => f.sortOrder)) + 1;
  const frames = m.frames.map((f, i) => ({ ...f, sortOrder: from + i }));
  const todo = frames.filter((f) => !already.has(`${f.date}:${frameAtMs(f)}`));

  console.log(`${live.name} (${live.id})`);
  for (const n of [...new Set(m.frames.map((f) => f.outfit))].sort((a, b) => a - b)) {
    const of = todo.filter((f) => f.outfit === n);
    console.log(`  衣装 ${n}: ${of.filter((f) => !f.unsure).length} 枚 + 自信なし ${of.filter((f) => f.unsure).length} 枚  ${[...new Set(of.map((f) => f.song))].join(" / ")}`);
  }
  console.log(`入れる ${todo.length} 枚 / もう入っている ${m.frames.length - todo.length} 枚`);
  if (!apply) return console.log("下見です。登録するには --apply を付けてください");
  if (!isVideoPlaybackConfigured()) fail("非公開バケットの設定 (R2_VIDEO_BUCKET_NAME など) がありません");

  let bytes = 0;
  const rows = await mapWithConcurrency(frames, 4, async (f) => {
    const image = await sharp(fileOf(f)).rotate().toBuffer({ resolveWithObject: true });
    const { width, height } = image.info;
    const rect = f.rect ?? cropAround(f.box, width, height);
    const area = toPixelRect(rect, width, height);
    if (!area) throw new Error(`切り抜く範囲が小さすぎます: ${f.file}`);
    const keys = frameKeys(live.id, f);
    const [crop, full] = await Promise.all([
      sharp(image.data).extract(area).webp({ quality: 90 }).toBuffer(),
      sharp(image.data).webp({ quality: 85 }).toBuffer(),
    ]);
    const thumb = await sharp(crop).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
    await Promise.all([
      uploadPlaybackBuffer(frameThumbKey(keys.cropKey), thumb, "image/webp"),
      uploadPlaybackBuffer(keys.cropKey, crop, "image/webp"),
      uploadPlaybackBuffer(keys.fullKey, full, "image/webp"),
    ]);
    bytes += crop.length + full.length + thumb.length;
    return { liveId: live.id, date: f.date, atMs: frameAtMs(f), song: f.song, videoAssetId: m.videos[f.date], outfit: f.outfit, sortOrder: f.sortOrder, unsure: f.unsure, rect, ...keys };
  });
  // 画像を全部置き終えてから行を入れる (画像の無い行を作らない)
  const { count } = await prismaInternal.liveFrame.createMany({ data: rows, skipDuplicates: true });
  console.log(`登録しました: ${count} 枚 (画像 ${(bytes / 1024 / 1024).toFixed(1)} MB)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prismaInternal.$disconnect());
