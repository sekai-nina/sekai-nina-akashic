"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { MaterialsStep, type ApplyMaterialsResult } from "@/components/materials-step";
import { applyMaterialsAction as applyMeetGreetMaterials } from "@/app/(main)/meetgreets/actions";
import { applyMaterialsAction as applyLiveMaterials } from "@/app/(main)/lives/actions";
import { studioCandidatesAction, type StudioCandidates } from "./actions";

/**
 * ミーグリ・ライブの素材候補 (準備画面の「素材」と同じチェックリスト)。チェックして企画に入れる。
 * 反映したら候補を引き直す (企画に入ったものが固定表示になる)
 */
export function CandidatesTab({ dossierId }: { dossierId: string }) {
  const [data, setData] = useState<StudioCandidates | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    return studioCandidatesAction(dossierId)
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "候補を読めませんでした"));
  }, [dossierId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="text-[0.72rem] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">{error}</p>;
  if (!data) {
    return (
      <p className="text-xs text-slate-400 flex items-center gap-1">
        <Loader2 size={12} className="animate-spin" /> 候補を集めています…
      </p>
    );
  }
  if (data.kind === null) return <p className="text-xs text-slate-400">素材候補はありません</p>;

  const { kind, containerId } = data;
  async function apply(assetIds: string[]): Promise<ApplyMaterialsResult> {
    const res = kind === "meetgreet" ? await applyMeetGreetMaterials(containerId, assetIds) : await applyLiveMaterials(containerId, assetIds);
    if (res.ok) await load();
    return res;
  }

  return (
    <div className="studio-candidates">
      <MaterialsStep groups={data.groups} topic={kind === "meetgreet" ? "ミーグリ" : "ライブ"} onApply={apply} />
    </div>
  );
}
