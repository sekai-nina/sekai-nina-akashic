import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { watchFileUrl } from "@/lib/domain/watch-videos";

/** R2 の再生用コピーの期限つき URL (動画そのものは通さない)。見えない・コピーの無い素材は 404 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const [{ id }, session] = await Promise.all([params, auth()]);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = await watchFileUrl(session.user.clearance, id);
  if (!url) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ url }, { headers: { "Cache-Control": "no-store" } });
}
