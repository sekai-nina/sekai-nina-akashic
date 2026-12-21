import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api-auth";
import { ARCHIVE_VOLUMES } from "@/lib/archive/config";
import { getArchiveChapters } from "@/lib/domain/archive";

// 1 年分のブログを形態素解析するので、既定より長めに取る
export const maxDuration = 60;

/**
 * Sekai Nina Archive (公開サイトの年鑑) の章データ。
 * `?year=2026` で巻を選び、`?until=<ISO 8601>` で締めの時刻を渡す (省くと期間の終わりまで)。
 * 公開する前提なので、キーのクリアランスに関わらず internal までしか返さない
 */
export async function GET(request: Request) {
  const auth = await requireApiAuth(request, "read");
  if (auth instanceof NextResponse) return auth;

  const url = new URL(request.url);
  const year = Number(url.searchParams.get("year"));
  const volume = ARCHIVE_VOLUMES[year];
  if (!volume) {
    return NextResponse.json({ error: `year must be one of ${Object.keys(ARCHIVE_VOLUMES).join(", ")}` }, { status: 400 });
  }
  const untilParam = url.searchParams.get("until");
  let until: Date | undefined;
  if (untilParam) {
    until = new Date(untilParam);
    if (isNaN(until.getTime())) {
      return NextResponse.json({ error: "until must be an ISO 8601 date-time" }, { status: 400 });
    }
  }

  const chapters = await getArchiveChapters(volume, { clearance: auth.clearance, until });
  return NextResponse.json(chapters);
}
