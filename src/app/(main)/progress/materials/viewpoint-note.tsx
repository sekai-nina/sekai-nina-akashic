import { listViewpoints } from "@/lib/domain/clip-viewpoints";
import { MATERIAL_VIEWPOINT } from "@/lib/look-back/blogs";

/** ここで付け外しする印が、見返す画面のどの観点のものか */
export async function ViewpointNote({ clearance }: { clearance: string }) {
  const name = (await listViewpoints(clearance)).find((v) => v.id === MATERIAL_VIEWPOINT)?.name;
  return name && <p className="text-xs text-slate-500">「クリップ済」は、見返す画面の観点「{name}」の印と同じものです。</p>;
}
