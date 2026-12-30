import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { placeDeviceImage } from "@/lib/domain/article-images";
import { WorkflowInputError } from "@/lib/domain/article-workflow";

/** 記事の本文に入れる、端末の写真を置く (`docs/article-studio-design.md` の「本文の画像」)。大きい写真はブラウザーが縮めて送る */
export const maxDuration = 60;

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "ログインし直してください" }, { status: 401 });
  // **member 以上に限る。** 誰でも見られる URL の R2 に置く口なので、読むだけの人に開けない
  if (!["admin", "member"].includes(session.user.role)) return NextResponse.json({ error: "画像を入れる権限がありません" }, { status: 403 });
  const file = (await request.formData().catch(() => null))?.get("file");
  if (!(file instanceof Blob) || !file.size) return NextResponse.json({ error: "画像を受け取れませんでした。もう一度押してください" }, { status: 400 });
  try {
    return NextResponse.json({ url: await placeDeviceImage(Buffer.from(await file.arrayBuffer())) });
  } catch (e) {
    if (e instanceof WorkflowInputError) return NextResponse.json({ error: e.message }, { status: 422 });
    console.error("[article-images]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "置けませんでした。少し待って、もう一度押してください" }, { status: 500 });
  }
}
