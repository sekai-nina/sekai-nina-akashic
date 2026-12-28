import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getMeetGreet } from "@/lib/domain/meetgreets";
import { meetGreetSketchStore } from "@/lib/domain/meetgreet-sketch";
import { uploadOwnSketch } from "@/lib/meetgreet/sketch-ref-routes";

type Params = { params: Promise<{ id: string }> };

/** 手元の絵をそのままスケッチにする (AI は呼ばない)。処理本体は src/lib/meetgreet/sketch-ref-routes.ts (ライブと共用) */
export const maxDuration = 60;

export async function POST(request: Request, { params }: Params) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // **member 以上に限る。** 公開 URL の R2 に置く口なので、読むだけの人に開けない (参考画像と同じ)
  if (!["admin", "member"].includes(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await params;
  const mg = await getMeetGreet(session.user, id);
  if (!mg) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return uploadOwnSketch(request, meetGreetSketchStore, session.user, mg);
}
