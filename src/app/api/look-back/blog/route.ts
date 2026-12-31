import { auth } from "@/lib/auth";
import { getBlogBody } from "@/lib/domain/look-back-blogs";

/** 読む画面の 1 本 (本文・写真・クリップ)。前後に動くたびに画面を描き直さないため */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const blog = id ? await getBlogBody(session.user, id) : null;
  if (!blog) return Response.json({ error: "ブログが見つかりません" }, { status: 404 });
  return Response.json(blog, { headers: { "Cache-Control": "no-store" } });
}
