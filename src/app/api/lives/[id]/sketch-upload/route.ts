import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getLive } from "@/lib/domain/lives";
import { WorkflowInputError } from "@/lib/domain/article-workflow";
import { outfitSketchOwner, outfitSketchStore } from "@/lib/domain/live-outfits";
import { liveSketchStore } from "@/lib/domain/live-sketch";
import { uploadOwnSketch } from "@/lib/meetgreet/sketch-ref-routes";

type Params = { params: Promise<{ id: string }> };

/** 手元の絵をそのままスケッチにする (AI は呼ばない)。処理本体は src/lib/meetgreet/sketch-ref-routes.ts (ミーグリと共用) */
export const maxDuration = 60;

export async function POST(request: Request, { params }: Params) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // **member 以上に限る。** 公開 URL の R2 に置く口なので、読むだけの人に開けない (参考画像と同じ)
  if (!["admin", "member"].includes(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await params;
  const live = await getLive(session.user, id);
  if (!live) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // 衣装 1 着の絵 (docs/live-outfits.md)
  const outfitId = new URL(request.url).searchParams.get("outfit");
  if (outfitId === null) return uploadOwnSketch(request, liveSketchStore, session.user, live);
  try {
    return await uploadOwnSketch(request, outfitSketchStore, session.user, await outfitSketchOwner(session.user, live, outfitId));
  } catch (e) {
    if (e instanceof WorkflowInputError) return NextResponse.json({ error: e.message }, { status: 404 });
    throw e;
  }
}
