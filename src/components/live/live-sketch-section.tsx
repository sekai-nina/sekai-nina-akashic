import { generateSketchAction, saveExtraSketchPromptAction, saveSketchCropsAction, selectSketchAction } from "@/app/(main)/lives/actions";
import { removeFrameRefAction } from "@/app/(main)/lives/[id]/frames/actions";
import { SketchStep } from "@/components/workflow/sketch-step";
import type { ActingUser } from "@/lib/domain/article-workflow";
import { listFrameRefs } from "@/lib/domain/live-frames";
import { listOutfits } from "@/lib/domain/live-outfits";
import { listSketchSources } from "@/lib/domain/live-sketch";
import type { LiveDetail } from "@/lib/domain/lives";
import { getSketchSetting } from "@/lib/domain/sketch-setting";
import { jsonStringArray } from "@/lib/meetgreet/config";
import { cropsFromJson } from "@/lib/meetgreet/crop";
import { refsFromJson } from "@/lib/meetgreet/sketch-refs";
import { getR2PublicUrl } from "@/lib/r2";
import { OutfitsPanel } from "./outfits-panel";

/**
 * ライブのスケッチの欄 (作業台とライブの画面で共用)。
 * 上が衣装ごとの絵と曲、下が記事の先頭に置く横長の 1 枚 (今までのもの)
 */
export async function LiveSketchSection({ user, live, outfitId, confirmCost }: { user: ActingUser; live: LiveDetail; outfitId?: string; confirmCost?: boolean }) {
  const [sources, setting, frames, { outfits, songs }] = await Promise.all([
    listSketchSources(user, live),
    getSketchSetting(),
    listFrameRefs(user, live.id),
    listOutfits(user, live.id),
  ]);
  const canEdit = user.role === "admin" || user.role === "member";
  const styleReference = { url: setting.styleReferenceUrl, isDefault: setting.isDefaultStyleReference, canEdit: user.role === "admin" };
  const crops = cropsFromJson(live.sketchCrops);
  const titles = [...new Set([...live.performances.flatMap((p) => p.setlist.filter((s) => s.participated).map((s) => s.title)), ...live.commonSongs])];

  const cover = (
    <SketchStep
      owner={{ kind: "live", id: live.id }}
      actions={{
        saveExtraPrompt: saveExtraSketchPromptAction.bind(null, live.id),
        generate: generateSketchAction.bind(null, live.id),
        saveCrops: saveSketchCropsAction.bind(null, live.id),
        select: selectSketchAction.bind(null, live.id),
        // 衣装ごとに持つライブでは、参照は衣装のもの。ここから外すと、衣装のほうからも消える
        removeFrame: outfits.length > 0 ? undefined : removeFrameRefAction.bind(null, live.id),
      }}
      sources={sources}
      candidates={jsonStringArray(live.sketchCandidates).map((key) => ({ key, url: getR2PublicUrl(key) })).reverse()}
      selectedKey={live.sketchKey}
      extraPrompt={live.extraSketchPrompt}
      crops={crops}
      refs={refsFromJson(live.sketchRefs).map((r) => ({ ...r, url: getR2PublicUrl(r.key) }))}
      frames={frames.registered ? { href: outfits.length > 0 ? null : `/lives/${live.id}/frames`, outfits: frames.outfits, total: frames.total, refs: frames.refs } : null}
      styleReference={styleReference}
      confirmCost={confirmCost}
    />
  );
  if (!canEdit) return cover;

  return (
    <div className="space-y-4">
      <OutfitsPanel
        liveId={live.id}
        outfits={outfits.map((o) => {
          const own = frames.byOutfit[o.id];
          return {
            ...o,
            frames: own ? { href: `/lives/${live.id}/frames?outfit=${o.id}`, outfits: 1, total: own.total, refs: own.refs } : null,
            linked: own?.linked ?? 0,
            cover: own?.cover ?? null,
          };
        })}
        songs={songs}
        performances={live.performances.map((p) => ({ date: p.date, label: p.label }))}
        titles={titles}
        initialId={outfitId ?? null}
        canStart={frames.loose}
        groupHref={frames.registered ? `/lives/${live.id}/frames` : null}
        sources={sources}
        crops={crops}
        styleReference={styleReference}
      />
      <details open={outfits.length === 0} className="rounded-lg border border-slate-200 bg-white">
        <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold text-slate-900">
          記事の先頭の画像（横長の 1 枚）<span className={"ml-1 text-xs font-normal " + (live.sketchKey ? "text-emerald-700" : "text-slate-500")}>{live.sketchKey ? "確定済み" : "まだ"}</span>
        </summary>
        <div className="border-t border-slate-200 p-3">{cover}</div>
      </details>
    </div>
  );
}
