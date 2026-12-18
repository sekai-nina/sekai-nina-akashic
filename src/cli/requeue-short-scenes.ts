/**
 * 3 分以下の動画の場面の分析を、もう一度やり直す依頼に戻す (一度きりの後片付け)。
 * docs/video-scenes-design.md「短い動画の切り抜き」
 *
 * 以前の場面ワーカーは 3 分以下の動画を、本人の割合にかかわらず動画全体の 1 場面にしていた (切り抜きを作らない)。
 * 新しいワーカーは本人の割合が 60% 未満なら本人の区間を切り抜くので、ギャラリーに出る短い動画を分析し直す。
 *
 * 対象: 分析が ready で長さ 3 分以下・まだ新しい判定 (result.ninaRatio) を持たない動画のうち、
 * ギャラリーに出るもの (坂井新奈の人物タグとサムネイル) で、顔認識で坂井新奈の顔 (auto / confirmed) があり、トークでないもの。
 * トークはワーカーが丸ごとにするので、分析し直しても変わらない。
 *
 * Usage:
 *   pnpm cli:requeue-short-scenes            # 下見: 対象を数えるだけ
 *   pnpm cli:requeue-short-scenes --apply    # 依頼を queued に戻す (sekai の場面ワーカーが順に処理する)
 *     --limit N   最大 N 本
 *     --rerun     新しい判定で分析済みの動画も対象にする (切り抜きの条件を変えたとき)
 *     --clipped   切り抜きを作った動画だけにする (--rerun と使う)
 *
 * 戻した依頼の結果は空になり、処理が終わるまで /video-scenes ではその動画が「生成待ち」になる。ギャラリーは元動画のまま出る。
 * 同じ slot のファイル行は使い回され、ワーカーが上げ直すときに Drive のファイルと R2 のコピーの key が外れる (initiateSceneFile)。
 * 要るもの: DIRECT_URL
 */
import { prismaInternal } from "@/lib/db";
import { NINA_ENTITY_ID } from "@/lib/nina";
import { SCENE_VERSION } from "@/lib/video-scenes/policy";

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const limitArg = argv.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(argv[limitArg + 1]) : Number.POSITIVE_INFINITY;
if (limitArg >= 0 && (!Number.isInteger(LIMIT) || LIMIT < 1)) {
  console.error("--limit には 1 以上の整数を渡す");
  process.exit(1);
}
const RERUN = argv.includes("--rerun");
const CLIPPED_ONLY = argv.includes("--clipped");
const SHORT_SECONDS = 180;

async function main() {
  if (!process.env.DIRECT_URL?.trim()) {
    throw new Error("DIRECT_URL が未設定です (prismaInternal が DATABASE_URL に無言でフォールバックする)");
  }
  const tasks = await prismaInternal.videoSceneTask.findMany({
    where: {
      kind: "analyze",
      status: "ready",
      requestKey: { startsWith: `${SCENE_VERSION}:analyze:` },
      asset: {
        kind: "video",
        thumbnailUrl: { not: null },
        entities: { some: { entityId: NINA_ENTITY_ID } },
        NOT: { entities: { some: { entity: { type: "tag", canonicalName: "トーク" } } } },
        faceDetections: {
          some: {
            OR: [
              { status: "auto", predictedEntityId: NINA_ENTITY_ID },
              { status: "confirmed", confirmedEntityId: NINA_ENTITY_ID },
            ],
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, result: true },
  });
  const targets = tasks
    .filter((t) => {
      const r = t.result as { duration?: unknown; ninaRatio?: unknown; scenes?: { videoFileId?: unknown }[] } | null;
      if (typeof r?.duration !== "number" || r.duration > SHORT_SECONDS) return false;
      if (!RERUN && r.ninaRatio !== undefined) return false;
      return !CLIPPED_ONLY || (Array.isArray(r.scenes) && r.scenes.some((s) => typeof s?.videoFileId === "string"));
    })
    .slice(0, Number.isFinite(LIMIT) ? LIMIT : undefined)
    .map((t) => t.id);
  console.log(`${APPLY ? "実行" : "下見"}: 分析し直す短い動画 ${targets.length} 本 (ready の分析 ${tasks.length} 件から)`);
  if (!APPLY || targets.length === 0) return;
  const { count } = await prismaInternal.videoSceneTask.updateMany({
    where: { id: { in: targets }, status: "ready" },
    data: { status: "queued", attempts: 0, leaseToken: null, leaseUntil: null, error: null, result: {} },
  });
  console.log(`queued に戻した: ${count} 本`);
}

main()
  .catch((err) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prismaInternal.$disconnect());
