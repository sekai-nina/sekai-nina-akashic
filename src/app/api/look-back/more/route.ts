import { auth } from "@/lib/auth";
import { getMoreItem } from "@/lib/domain/look-back-more";
import { moreKind } from "@/lib/look-back/more";

/** 雑誌・ラジオ・Instagram の 1 件 (写真・声・文・クリップ)。前後に動くたびに画面を描き直さないため。写真と声は中継しない */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(request.url).searchParams;
  const kind = moreKind(q.get("kind"));
  const item = kind && (await getMoreItem(session.user, kind.key, q.get("key") ?? ""));
  if (!item) return Response.json({ error: "見つかりません" }, { status: 404 });
  return Response.json(item, { headers: { "Cache-Control": "no-store" } });
}
