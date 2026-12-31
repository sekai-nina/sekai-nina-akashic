import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { momentTarget } from "@/lib/domain/watch-videos";

/** クリップの時刻から、その動画を見る画面へ移る (docs/look-back-design.md)。番組かライブかは、ここで決める */
export default async function OpenMomentPage({ searchParams }: { searchParams: Promise<{ id?: string; t?: string }> }) {
  const [{ id, t }, session] = await Promise.all([searchParams, auth()]);
  if (!session?.user || typeof id !== "string" || !id) notFound();
  redirect(await momentTarget(session.user, id, typeof t === "string" && /^\d{1,5}$/.test(t) ? Number(t) : null));
}
