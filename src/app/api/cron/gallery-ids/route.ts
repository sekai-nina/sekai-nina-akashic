import { NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { prisma } from "@/lib/db";
import { getGalleryIds } from "@/lib/gallery/ids";
import type { GalleryFilter } from "@/lib/gallery/filters";
import { NINA_ENTITY_ID } from "@/lib/nina";

export const maxDuration = 60;

/** よく開く絞り込み: 一覧の既定 (顔認識)・スライドショーの既定 (大きく写っているもの)・切り抜きだけ */
const WARM_FILTERS: GalleryFilter[] = [
  { entityIds: [NINA_ENTITY_ID], faceEntityId: NINA_ENTITY_ID },
  { entityIds: [NINA_ENTITY_ID], faceEntityId: NINA_ENTITY_ID, largeFace: true },
  { entityIds: [NINA_ENTITY_ID], clipsOnly: true },
];

/**
 * ギャラリーの id の一覧のキャッシュ (`getGalleryIds`、5 分) を温めておく。`vercel.json` の crons から 5 分ごと。
 *
 * キャッシュが切れていても `unstable_cache` は古い一覧をすぐ返して裏で読み直すが、デプロイの後やしばらく誰も開かなかった後は
 * 一覧が無く、開いた人が一覧の作り直し (DB が冷えていると 2〜8 秒) を待っていた (2026-12-18 の計測で /gallery 10 秒)。
 * ここで先に読んでおけば、人が開いたときは覚えた一覧を読むだけになる。中身 (タイトル・URL) は覚えない
 */
export async function GET(request: Request) {
  const denied = authorizeCron(request);
  if (denied) return denied;

  const started = Date.now();
  const clearances = (await prisma.user.findMany({ select: { clearance: true }, distinct: ["clearance"] })).map((u) => u.clearance);
  const results: string[] = [];
  // 並べると DB の重い読み込みが重なるので 1 本ずつ
  for (const clearance of clearances) {
    for (const filter of WARM_FILTERS) {
      const t = Date.now();
      try {
        const ids = await getGalleryIds(clearance, filter);
        results.push(`${clearance}:${ids.length}:${Date.now() - t}ms`);
      } catch (error) {
        console.error(`[gallery-ids] ${clearance} ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const ms = Date.now() - started;
  if (ms >= 3_000) console.warn(`[gallery-ids] ${ms}ms ${results.join(" ")}`);
  return NextResponse.json({ ms, results });
}
