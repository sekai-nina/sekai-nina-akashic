import { auth } from "@/lib/auth";
import { listProgress } from "@/lib/domain/look-back-progress";

/** 「どこまで済んだか」の表。最初の画面を待たせないように、出たあとで画面から取る (docs/look-back-design.md) */
export async function GET() {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(await listProgress(session.user, Date.now()), { headers: { "Cache-Control": "no-store" } });
}
