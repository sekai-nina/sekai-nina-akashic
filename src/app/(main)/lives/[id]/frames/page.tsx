import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { listLiveFrames } from "@/lib/domain/live-frames";
import { getLive } from "@/lib/domain/lives";
import { maxReferencePhotos } from "@/lib/meetgreet/config";
import { FramePicker } from "./frame-picker";

/**
 * ライブ映像の衣装のコマから、スケッチの参照に使うものを選ぶ (docs/live-frames.md)。
 * コマを入れていないライブには入口も出ないので、直に開いたらライブの画面へ戻す
 */
export default async function LiveFramesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user) notFound();
  const [live, frames] = await Promise.all([getLive(session.user, id), listLiveFrames(session.user, id)]);
  if (!live) notFound();
  if (frames.length === 0) redirect(`/lives/${id}`);

  return (
    <div className="max-w-4xl mx-auto">
      <Link href={`/lives/${id}`} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700">
        <ArrowLeft size={14} /> {live.name}
      </Link>
      <h1 className="mt-2 text-xl font-bold text-slate-900">映像の衣装を選ぶ</h1>
      <p className="mt-1 mb-4 text-xs text-slate-500">
        スケッチの参照に使うコマを選びます。違うものを外して、下のボタンを押してください。記事・関連メディア・ギャラリーには出ません。
      </p>
      <FramePicker
        liveId={id}
        frames={frames}
        max={maxReferencePhotos(false)}
        // 企画が見えない人は作業台を開けないので、ライブの画面のスケッチへ
        next={live.dossier ? `/studio/${live.dossierId}?tab=sketch` : `/lives/${id}#sketch`}
      />
    </div>
  );
}
