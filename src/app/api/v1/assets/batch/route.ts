import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api-auth";
import { ASSET_BATCH_MAX_IDS, getAssetSummaries } from "@/lib/domain/assets";

/**
 * アセットを ID でまとめて引く (出典の表示に要る列だけ)。サイトの組み立てが記事の出典を取るのに使う。
 * body: { ids: string[] } → { items: [...], missing: string[] }
 * missing は無い ID とクリアランス外の ID (`GET /assets/:id` の 404 と同じ扱い)
 */
export async function POST(request: Request) {
  const auth = await requireApiAuth(request, "read");
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const { ids } = (body ?? {}) as { ids?: unknown };
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && id.length > 0)) {
    return NextResponse.json({ error: "ids must be an array of non-empty strings" }, { status: 400 });
  }
  const unique = [...new Set(ids as string[])];
  if (unique.length > ASSET_BATCH_MAX_IDS) {
    return NextResponse.json({ error: `ids は ${ASSET_BATCH_MAX_IDS} 件までです` }, { status: 400 });
  }

  const items = unique.length > 0 ? await getAssetSummaries(unique, auth.clearance) : [];
  const found = new Set(items.map((a) => a.id));
  return NextResponse.json({ items, missing: unique.filter((id) => !found.has(id)) });
}
