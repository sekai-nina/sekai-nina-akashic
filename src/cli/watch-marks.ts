/**
 * 動画のページ (`/watch`) に並ぶ YouTube の動画のうち、見られなくなったもの (非公開・削除) に印を付ける。
 * 印は出典 (SourceRecord) の `metadata.youtubeGone`。付くと、手元の Drive の写しで再生するか「YouTube で非公開」と出す。
 *
 * 印が無くても再生の画面は断られた時点で同じ案内に切り替わるので、定期には回さない。確かめるのは印の無いものだけ。
 *
 * Usage:
 *   pnpm cli:watch-marks            # 下見 (何もしない)
 *   pnpm cli:watch-marks --apply    # 書く前の値を ~/akashic-backups/ に控えてから書く
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { prisma, prismaInternal } from "@/lib/db";
import { listWatchVideos } from "@/lib/domain/watch-videos";
import { youtubeId } from "@/lib/video/watch";

const APPLY = process.argv.includes("--apply");
/** YouTube に一度に聞く数 */
const AT_ONCE = 5;

/** 403 = 非公開、404 = 削除。401 (埋め込み不可) は YouTube では見られるので、印を付けない */
async function statusOf(yt: string): Promise<number> {
  const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${yt}`)}`;
  return (await fetch(url, { signal: AbortSignal.timeout(10_000) })).status;
}

async function main() {
  if (!process.env.DIRECT_URL?.trim()) {
    console.error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
    process.exit(1);
  }
  const videos = (await listWatchVideos("restricted")).filter((v) => v.by === "youtube");
  const gone: typeof videos = [];
  const other: string[] = [];
  for (let i = 0; i < videos.length; i += AT_ONCE) {
    const part = videos.slice(i, i + AT_ONCE);
    const got = await Promise.all(part.map((v) => statusOf(v.yt!).catch(() => 0)));
    part.forEach((v, n) => {
      if (got[n] === 403 || got[n] === 404) gone.push(v);
      else if (got[n] !== 200) other.push(`${got[n]} ${v.title}`);
    });
  }
  const records = (await prismaInternal.sourceRecord.findMany({ where: { assetId: { in: gone.map((v) => v.id) } }, select: { id: true, assetId: true, url: true, metadata: true } })).filter(
    (r) => youtubeId(r.url) === gone.find((v) => v.id === r.assetId)!.yt
  );
  console.log(`確かめた ${videos.length} 本 / 見られない ${gone.length} 本 (印を付ける出典 ${records.length} 件)`);
  for (const v of gone) console.log(`  ${v.date} ${v.title} ${v.drive ? "→ 手元の写しで再生" : "→ 再生できない"}`);
  if (other.length > 0) console.log(`印を付けないもの (埋め込み不可・確かめられず): ${other.length} 本`, other);

  if (!APPLY) return console.log("下見のみ。--apply で書き込む");
  if (records.length === 0) return;
  const dir = join(homedir(), "akashic-backups");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `watch-marks-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(records, null, 2));
  await prismaInternal.$transaction(
    records.map((r) => prismaInternal.sourceRecord.update({ where: { id: r.id }, data: { metadata: { ...((r.metadata as object | null) ?? {}), youtubeGone: true } } }))
  );
  console.log(`${records.length} 件に印を付けました。前の値: ${file}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => Promise.all([prisma.$disconnect(), prismaInternal.$disconnect()]));
