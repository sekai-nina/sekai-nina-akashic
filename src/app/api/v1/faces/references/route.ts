import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api-auth";
import {
  listFaceReferenceChanges,
  listFaceReferenceManifest,
  listFaceReferences,
  listFaceReferencesByIds,
  REFERENCE_IDS_MAX,
  REFERENCE_MANIFEST_MAX_LIMIT,
  REFERENCES_MAX_LIMIT,
} from "@/lib/domain/faces";
import { FACE_WORKER_PERMISSION } from "@/lib/faces/policy";

/**
 * 顔認識 (#384): 参照に足す顔 (人が見た顔だけ)。推論ワーカーがアー写と合わせて使う。
 * `entityId` はそのメンバーの手本、`negativeEntityId` は人が却下した「そのメンバーではない」手本 (#447)。
 * - 全部: GET /api/v1/faces/references?after=<id>&limit=1000 — id の昇順。`next` が null になるまで続きを取る
 * - 差分 (#420): GET /api/v1/faces/references?updatedAfter=<ISO8601>&after=<next>&limit=1000 —
 *   その時刻より後に変わった、人が見た顔を `(updatedAt, id)` の昇順で。`embedding: null` は手本から外す顔
 * - 一覧: GET /api/v1/faces/references?manifest=1&after=<id> — 全件の `[id, rev]` だけ (特徴量なし)。消えた顔・変わった顔を見つける
 * - 指定: GET /api/v1/faces/references?ids=<id>,<id>… — 一覧と印が違った顔だけを取る
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireApiAuth(request, FACE_WORKER_PERMISSION);
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(request.url);
  const after = searchParams.get("after") || undefined;
  const manifest = searchParams.get("manifest") === "1";
  const maxLimit = manifest ? REFERENCE_MANIFEST_MAX_LIMIT : REFERENCES_MAX_LIMIT;
  const limit = Number(searchParams.get("limit") ?? maxLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    return NextResponse.json({ error: `limit は 1..${maxLimit}` }, { status: 400 });
  }

  if (manifest) {
    const entries = await listFaceReferenceManifest(auth.clearance, after, limit);
    const next = entries.length === limit ? entries[entries.length - 1][0] : null;
    return NextResponse.json({ manifest: entries, next }, { headers: { "Cache-Control": "no-store" } });
  }

  const idsRaw = searchParams.get("ids");
  if (idsRaw !== null) {
    const ids = [...new Set(idsRaw.split(",").filter(Boolean))];
    if (ids.length === 0 || ids.length > REFERENCE_IDS_MAX) {
      return NextResponse.json({ error: `ids は 1..${REFERENCE_IDS_MAX} 件` }, { status: 400 });
    }
    const items = await listFaceReferencesByIds(auth.clearance, ids);
    return NextResponse.json({ items, next: null }, { headers: { "Cache-Control": "no-store" } });
  }

  const updatedAfterRaw = searchParams.get("updatedAfter");
  if (updatedAfterRaw) {
    const updatedAfter = new Date(updatedAfterRaw);
    if (Number.isNaN(updatedAfter.getTime())) {
      return NextResponse.json({ error: "updatedAfter は ISO8601 の日時" }, { status: 400 });
    }
    // 続きのカーソルは "<updatedAt の ISO8601>|<id>"
    let cursor: { updatedAt: Date; id: string } | null = null;
    if (after) {
      const [iso, id] = after.split("|");
      const at = new Date(iso);
      if (!id || Number.isNaN(at.getTime())) return NextResponse.json({ error: "after の形が違う" }, { status: 400 });
      cursor = { updatedAt: at, id };
    }
    const items = await listFaceReferenceChanges(auth.clearance, updatedAfter, cursor, limit);
    const last = items[items.length - 1];
    const next = items.length === limit && last ? `${last.updatedAt.toISOString()}|${last.id}` : null;
    return NextResponse.json({ items, next }, { headers: { "Cache-Control": "no-store" } });
  }

  const items = await listFaceReferences(auth.clearance, after, limit);
  const next = items.length === limit ? items[items.length - 1].id : null;
  return NextResponse.json({ items, next }, { headers: { "Cache-Control": "no-store" } });
}
