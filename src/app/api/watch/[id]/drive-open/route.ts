import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { isDriveOpen, watchDriveFile } from "@/lib/domain/watch-videos";

/** Drive の動画が、ログインなしで埋め込めるか (動画そのものは通さない)。見えない素材は 404 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const [{ id }, session] = await Promise.all([params, auth()]);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const file = await watchDriveFile(session.user.clearance, id);
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ open: await isDriveOpen(file) });
}
