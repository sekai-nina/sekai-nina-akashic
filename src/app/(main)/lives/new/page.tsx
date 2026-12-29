import { ArrowLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { countAssetsByEntityType } from "@/lib/domain/entities";
import { listSongKeys } from "@/lib/domain/songs";
import { REPORT_WINDOW_DAYS } from "@/lib/meetgreet/config";
import { NewLiveForm } from "./new-form";
import { PageBackLink } from "@/components/page-back-link";

export default async function NewLivePage() {
  const session = await auth();
  if (!session?.user) notFound();

  // 過去のライブは既に event エンティティがある (ライブ MV の取り込み等)。名前を打ち直して
  // 別のエンティティができないよう、選べるようにする。event は place ではないので
  // クリアランスの絞り (entityClearanceWhere) は要らない。
  // 紐づきアセット数は `_count.assets` で数えない: AssetEntity 全体 (44 万行) を RLS 越しに数える SQL になり、
  // 本番で 6〜18 秒かかって 15 秒の上限を超えていた (2026-12-26)。イベントの行だけを RLS を通さずに区分で絞って数える (見える分だけ)
  const [events, counts, songKeys] = await Promise.all([
    prisma.entity.findMany({
      where: { type: "event" },
      select: { id: true, canonicalName: true },
      orderBy: { canonicalName: "asc" },
    }),
    countAssetsByEntityType("event", session.user.clearance),
    listSongKeys(),
  ]);

  return (
    <div className="max-w-2xl mx-auto">
      <PageBackLink href="/lives/work" className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-600">
        <ArrowLeft size={14} /> ライブ一覧へ
      </PageBackLink>
      <h1 className="text-2xl font-bold text-slate-900 mt-2 mb-1">ライブを追加</h1>
      <p className="text-slate-500 text-sm mb-6">
        素材の企画と X レポ収集 (公演ごとに当日〜
        {REPORT_WINDOW_DAYS === 1 ? "翌日" : `${REPORT_WINDOW_DAYS} 日後`}) を用意します。
        <strong>X の収集はここでは走りません。</strong>
        公演と曲は後からも直せます。
      </p>
      <NewLiveForm
        events={events.map((e) => ({ id: e.id, name: e.canonicalName, assetCount: counts[e.id] ?? 0 }))}
        songKeys={songKeys}
      />
    </div>
  );
}
