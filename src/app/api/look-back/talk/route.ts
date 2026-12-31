import { auth } from "@/lib/auth";
import { freshTalkMedia } from "@/lib/domain/look-back-talks";

/** 動画・声の新しい URL。読む画面を何時間も開いたままにして、期限が切れたときだけ引く。中身は中継しない */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const src = id ? await freshTalkMedia(session.user, id) : null;
  return Response.json({ src }, { status: src ? 200 : 404, headers: { "Cache-Control": "no-store" } });
}
