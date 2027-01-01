"use client";

import Link from "next/link";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointMark } from "@/components/viewpoint/viewpoint-mark";
import type { AssetMaterialProgress } from "@/lib/domain/material-clip-progress";
import type { Viewpoint } from "@/lib/look-back/blogs";
import { SOURCE_LISTS } from "@/lib/look-back/source-lists";
import { MATERIAL_PROGRESS_LABELS as L, MATERIAL_SOURCE_LABELS } from "@/lib/utils";

/** この素材の「クリップし切った」。見返す画面と同じ部品で、今の観点にだけ付ける (docs/look-back-design.md) */
export function MaterialClipPanel({ items, viewpoints, current, editable, canEditViewpoints }: {
  items: AssetMaterialProgress[]; viewpoints: Viewpoint[]; current: string | null; editable: boolean; canEditViewpoints: boolean;
}) {
  const viewpoint = useViewpoint(current);
  if (!items.length) return null;
  return <section className="side-sec space-y-3">
    <h2 className="label">{L.clipProgress}</h2>
    {items.map((item) => <div key={JSON.stringify([item.sourceKey, item.itemKey])} className="space-y-1">
      <Link href={SOURCE_LISTS[item.sourceKey]} className="block text-xs text-indigo-700 hover:underline">
        {MATERIAL_SOURCE_LABELS[item.sourceKey]} · {item.itemTitle || item.itemKey}
      </Link>
      {item.sourceKey === "talk" && <p className="text-xs text-slate-500">{L.daily}</p>}
      <ViewpointMark sourceKey={item.sourceKey} itemKey={item.itemKey} viewpoints={viewpoints} current={viewpoint.id} onChoose={viewpoint.choose}
        done={item.done} canMark={editable} canEdit={canEditViewpoints} allowNone={false} />
    </div>)}
  </section>;
}
