/**
 * ライブの一覧と曲の行に出す絵を登録する (docs/live-thumbs.md)。既定は下見で、`--apply` を付けたときだけ書く。
 *
 * 映像の絵は 480×270 の webp にして非公開バケット (R2_VIDEO_BUCKET_NAME) の `live-thumbs/<ライブ>/` に置き、行は `LiveThumb` にだけ足す。
 * 今ある絵と行は消さず、上書きもしない。もうある絵は飛ばすので、途中で止まったら同じ目録で流し直す。
 * もう絵のあるライブに足すと、後ろに並ぶ (一覧に出ている 1 枚は変わらない)。
 *
 * Usage:
 *   pnpm cli:live-thumbs <目録.json>…            # 下見
 *   pnpm cli:live-thumbs <目録.json>… --apply    # 登録
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import sharp from "sharp";
import { mapWithConcurrency } from "@/lib/async";
import { accessibleClassifications } from "@/lib/classification";
import { prismaInternal } from "@/lib/db";
import { clipIds, isPhoto, THUMB_HEIGHT, thumbCaption, thumbKey, ThumbManifestSchema, THUMB_WIDTH, type FrameThumb } from "@/lib/live/thumbs-import";
import { toPixelRect } from "@/lib/meetgreet/crop";
import { headPlaybackObject, isVideoPlaybackConfigured, uploadPlaybackBuffer } from "@/lib/r2/videos";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const paths = args.filter((a) => !a.startsWith("--"));

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function shrink(file: string, rect: FrameThumb["rect"]): Promise<Buffer> {
  const image = await sharp(file).rotate().toBuffer({ resolveWithObject: true });
  const area = toPixelRect(rect, image.info.width, image.info.height);
  if (!area) throw new Error(`使う範囲が小さすぎます: ${file}`);
  return sharp(image.data).extract(area).resize({ width: THUMB_WIDTH, height: THUMB_HEIGHT, fit: "cover" }).webp({ quality: 74 }).toBuffer();
}

async function importOne(path: string) {
  const parsed = ThumbManifestSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) fail(`${path}: 目録の形が違います\n${parsed.error.issues.slice(0, 10).map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  const m = parsed.data;
  const live = await prismaInternal.live.findUnique({
    where: { id: m.live },
    select: {
      id: true, name: true, classification: true,
      performances: { select: { date: true } },
      songClips: { select: { id: true, date: true, label: true, position: true, title: true } },
      thumbs: { select: { key: true, assetId: true, sortOrder: true, songClipId: true } },
    },
  });
  if (!live) fail(`ライブが見つかりません: ${m.live}`);

  const problems: string[] = [];
  const allowed = accessibleClassifications(live.classification);
  const ids = [...new Set(m.thumbs.map((t) => (isPhoto(t) ? t.asset : t.video)))];
  const assets = await prismaInternal.asset.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, classification: true, thumbnailUrl: true } });
  for (const t of m.thumbs) {
    const a = assets.find((x) => x.id === (isPhoto(t) ? t.asset : t.video));
    const name = isPhoto(t) ? t.caption : t.file;
    if (!a || a.kind !== (isPhoto(t) ? "image" : "video")) problems.push(`${name}: アセットが見つかりません`);
    else if (!allowed.includes(a.classification)) problems.push(`${name}: アセットの機密がライブより高い`);
    else if (isPhoto(t) && !a.thumbnailUrl) problems.push(`${name}: 写真にサムネイルがありません`);
    if (isPhoto(t)) continue;
    if (!existsSync(resolve(dirname(path), t.file))) problems.push(`ファイルがありません: ${t.file}`);
    if (t.date && !live.performances.some((p) => p.date === t.date)) problems.push(`${name}: ${t.date} はこのライブの公演日ではありません`);
  }
  if (problems.length > 0) fail(`${live.name}\n${problems.map((p) => `- ${p}`).join("\n")}`);

  const linked = clipIds(m.thumbs, live.songClips, live.thumbs.flatMap((t) => t.songClipId ?? []));
  const from = Math.max(-1, ...live.thumbs.map((t) => t.sortOrder)) + 1;
  const rows = await mapWithConcurrency(m.thumbs.map((t, i) => ({ t, sortOrder: from + i, songClipId: linked[i] })), 4, async ({ t, ...rest }) => {
    if (isPhoto(t)) return { row: { liveId: live.id, assetId: t.asset, caption: t.caption, focusY: t.focusY, ...rest }, body: null };
    const body = await shrink(resolve(dirname(path), t.file), t.rect);
    const key = thumbKey(live.id, createHash("sha256").update(body).digest("hex"));
    return { row: { liveId: live.id, key, caption: thumbCaption(t), videoAssetId: t.video, atMs: Math.round(t.atSec * 1000), ...rest }, body };
  });
  const todo = rows.filter(({ row }) => !live.thumbs.some((x) => ("key" in row ? x.key === row.key : x.assetId === row.assetId)));
  const bytes = todo.reduce((n, r) => n + (r.body?.length ?? 0), 0);
  console.log(`${live.name}: 入れる ${todo.length} 枚 (曲に結ぶ ${todo.filter((r) => r.row.songClipId).length}・写真 ${todo.filter((r) => !r.body).length}・${(bytes / 1024).toFixed(0)} KB) / もう入っている ${rows.length - todo.length} 枚${live.thumbs.length === 0 ? `  一覧: ${rows[0].row.caption}` : ""}`);
  if (!apply) return;

  // 絵を全部置き終えてから行を入れる (絵の無い行を作らない)。名前は中身で決まるので、もうあれば同じ絵
  await mapWithConcurrency(todo, 4, async ({ row, body }) => {
    if (body && "key" in row && (await headPlaybackObject(row.key!)) === null) await uploadPlaybackBuffer(row.key!, body, "image/webp");
  });
  const { count } = await prismaInternal.liveThumb.createMany({ data: todo.map((r) => r.row), skipDuplicates: true });
  console.log(`  登録しました: ${count} 枚`);
}

async function main() {
  if (paths.length === 0) fail("目録の JSON を渡してください: pnpm cli:live-thumbs <目録.json>… [--apply]");
  if (!process.env.DIRECT_URL) fail("DIRECT_URL が未設定です (RLS で無言の 0 行になるのを避けるため、要る)");
  if (apply && !isVideoPlaybackConfigured()) fail("非公開バケットの設定 (R2_VIDEO_BUCKET_NAME など) がありません");
  for (const path of paths) await importOne(path);
  if (!apply) console.log("下見です。登録するには --apply を付けてください");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prismaInternal.$disconnect());
