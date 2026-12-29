import { ArrowLeft } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { listLiveFrames } from "@/lib/domain/live-frames";
import { getLive } from "@/lib/domain/lives";
import { maxReferencePhotos } from "@/lib/meetgreet/config";
import { FramePicker } from "./frame-picker";
import { PageBackLink } from "@/components/page-back-link";

/**
 * ライブ映像の衣装のコマから、スケッチの参照に使うものを選ぶ (docs/live-frames.md)。
 * コマを入れていないライブには入口も出ないので、直に開いたらライブの画面へ戻す
 */
export default async function LiveFramesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ outfit?: string }> }) {
  const [{ id }, { outfit }] = await Promise.all([params, searchParams]);
  const session = await auth();
  if (!session?.user) notFound();
  const [live, all] = await Promise.all([getLive(session.user, id), listLiveFrames(session.user, id)]);
  if (!live) notFound();
  // 衣装 1 着の分だけを選ぶとき (docs/live-outfits.md)。まとめて無くなった衣装なら、全部を出す
  const own = outfit ? all.filter((f) => f.outfitId === outfit) : [];
  const outfitId = own.length > 0 ? outfit : undefined;
  const frames = outfitId ? own : all;
  if (frames.length === 0) redirect(`/lives/${id}`);
  const groupOnly = !outfitId && all.some((f) => f.outfitId);
  const back = outfitId ? `&outfit=${outfitId}` : "";

  return (
    <div className="max-w-4xl mx-auto">
      <PageBackLink href={`/lives/${id}`} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700">
        <ArrowLeft size={14} /> {live.name}
      </PageBackLink>
      <h1 className="mt-2 text-xl font-bold text-slate-900">{outfitId ? `衣装 ${frames[0].outfit} のコマを選ぶ` : groupOnly ? "衣装の分け方を直す" : "映像の衣装を選ぶ"}</h1>
      <p className="mt-1 mb-4 text-xs text-slate-500">
        {groupOnly
          ? "右上の印で大きく見え、そこから別の衣装に分けられます。直した分け方はすぐ保存され、絵と曲も付いていきます。参照に使うコマは、作業台で衣装を 1 着ずつ選んでください。"
          : "スケッチの参照に使うコマを選びます。違うものを外して、下のボタンを押してください。記事・関連メディア・ギャラリーには出ません。"}
      </p>
      <FramePicker
        key={outfitId ?? "all"}
        liveId={id}
        outfitId={outfitId}
        groupOnly={groupOnly}
        frames={frames}
        max={maxReferencePhotos(false)}
        // 企画が見えない人は作業台を開けないので、ライブの画面のスケッチへ
        next={live.dossier ? `/studio/${live.dossierId}?tab=sketch${back}` : `/lives/${id}${outfitId ? `?outfit=${outfitId}` : ""}#sketch`}
      />
    </div>
  );
}
