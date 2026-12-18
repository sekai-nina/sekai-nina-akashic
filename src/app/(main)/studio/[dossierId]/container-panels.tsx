import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { getMeetGreet, meetGreetTitle } from "@/lib/domain/meetgreets";
import { getLive, livePeriodLabel } from "@/lib/domain/lives";
import { listSongKeys, listSongParticipation } from "@/lib/domain/songs";
import { getSketchSetting } from "@/lib/domain/sketch-setting";
import { listSketchSources as listMeetGreetSketchSources } from "@/lib/domain/meetgreet-sketch";
import { listSketchSources as listLiveSketchSources } from "@/lib/domain/live-sketch";
import { getPreviewSources } from "@/lib/domain/meetgreet-preview";
import { jsonStringArray } from "@/lib/meetgreet/config";
import { cropsFromJson } from "@/lib/meetgreet/crop";
import { refsFromJson } from "@/lib/meetgreet/sketch-refs";
import { getR2PublicUrl } from "@/lib/r2";
import { todayJst } from "@/lib/utils";
import { SketchStep } from "@/components/workflow/sketch-step";
import * as mgActions from "@/app/(main)/meetgreets/actions";
import * as liveActions from "@/app/(main)/lives/actions";
import { MetaForm as MeetGreetMetaForm } from "@/app/(main)/meetgreets/[id]/meta-form";
import { PreviewForm } from "@/app/(main)/meetgreets/[id]/preview-form";
import { MetaForm as LiveMetaForm } from "@/app/(main)/lives/[id]/meta-form";
import { SetlistForm } from "@/app/(main)/lives/[id]/setlist-form";
import { PerformanceSetlistForm } from "@/app/(main)/lives/[id]/performance-setlist-form";

/**
 * 作業台に出すミーグリ・ライブの準備画面の部品 (スケッチ・公演と披露曲・開催情報)。
 * 準備画面 (`/meetgreets/[id]`・`/lives/[id]`) と同じ部品・同じ Server Action を使う。
 * Action が再検証すると作業台ごと描き直されるので、生成した候補や保存した値はそのまま出る。
 * どれも `<Suspense>` の中で読む (作業台の最初の描画を待たせない)
 */

type User = Parameters<typeof getMeetGreet>[0] & { role: string };

/** スケッチ (記事のサムネになる)。費用がかかるので生成の前に確認を挟む */
export async function StudioSketchPanel({ user, kind, id }: { user: User; kind: "meetgreet" | "live"; id: string }) {
  const owner = kind === "meetgreet" ? await getMeetGreet(user, id) : await getLive(user, id);
  if (!owner) return <p className="text-xs text-slate-400">スケッチを表示できません</p>;
  const [sources, setting] = await Promise.all([
    kind === "meetgreet"
      ? listMeetGreetSketchSources(user, owner as NonNullable<Awaited<ReturnType<typeof getMeetGreet>>>)
      : listLiveSketchSources(user, owner as NonNullable<Awaited<ReturnType<typeof getLive>>>),
    getSketchSetting(),
  ]);
  const actions = kind === "meetgreet" ? mgActions : liveActions;
  const candidates = jsonStringArray(owner.sketchCandidates)
    .map((key) => ({ key, url: getR2PublicUrl(key) }))
    .reverse();
  return (
    <div className="studio-sketch space-y-2">
      <p className="text-[11px] text-slate-500">
        {kind === "meetgreet" ? "その日の服装のスケッチ。確定したものが記事のサムネになります。" : "ステージ衣装のスケッチ。確定したものが記事のサムネになります。"}
        {owner.sketchKey && (
          <a href={getR2PublicUrl(owner.sketchKey)} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center gap-0.5 text-indigo-700 hover:underline">
            確定した画像 <ExternalLink size={10} />
          </a>
        )}
      </p>
      <SketchStep
        owner={{ kind, id }}
        actions={{
          saveExtraPrompt: actions.saveExtraSketchPromptAction.bind(null, id),
          generate: actions.generateSketchAction.bind(null, id),
          saveCrops: actions.saveSketchCropsAction.bind(null, id),
          select: actions.selectSketchAction.bind(null, id),
        }}
        sources={sources}
        candidates={candidates}
        selectedKey={owner.sketchKey}
        extraPrompt={owner.extraSketchPrompt}
        crops={cropsFromJson(owner.sketchCrops)}
        refs={refsFromJson(owner.sketchRefs).map((r) => ({ ...r, url: getR2PublicUrl(r.key) }))}
        styleReference={{
          url: setting.styleReferenceUrl,
          isDefault: setting.isDefaultStyleReference,
          canEdit: user.role === "admin",
        }}
        confirmCost
      />
    </div>
  );
}

/** ライブの公演と披露曲 (記事の「公演」の表になる) */
export async function StudioSetlistPanel({ user, id }: { user: User; id: string }) {
  const [live, songKeys, participation] = await Promise.all([getLive(user, id), listSongKeys(), listSongParticipation()]);
  if (!live) return <p className="text-xs text-slate-400">公演を表示できません</p>;
  return (
    <div className="space-y-4">
      <p className="text-[11px] text-slate-500">
        記事の「公演」の表になります (保存して記事の差分を保存すると表が組み直されます)。全公演で披露した曲は共通披露曲に、その公演だけの曲は行の追加曲に入れてください。
      </p>
      <SetlistForm liveId={live.id} commonSongs={live.commonSongs} performances={live.performances} knownKeys={songKeys} />
      <div>
        <h3 className="mb-1 text-xs font-semibold text-slate-600">セトリ (全曲)</h3>
        {live.performances.length > 0 ? (
          <PerformanceSetlistForm liveId={live.id} performances={live.performances} participation={participation} knownKeys={songKeys} />
        ) : (
          <p className="text-xs text-slate-500">先に公演を保存してください</p>
        )}
      </div>
    </div>
  );
}

/** 開催情報 (ミーグリ: シングル・会場・盤・ペア・予告コーデ / ライブ: 名前・補足・イベント)。右の「AI・準備」に出す */
export async function StudioContainerInfo({ user, kind, id }: { user: User; kind: "meetgreet" | "live"; id: string }) {
  if (kind === "meetgreet") {
    const mg = await getMeetGreet(user, id);
    if (!mg) return null;
    const previewSources = await getPreviewSources(user.clearance, mg.previewSourceAssetIds);
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xs font-semibold text-slate-600">開催情報</h2>
          <Link href={`/meetgreets/${mg.id}`} className="text-[11px] text-slate-500 hover:underline">準備画面 →</Link>
        </div>
        <p className="mt-1 text-sm font-medium text-slate-800">{meetGreetTitle(mg)}</p>
        <div className="studio-info-form">
          <MeetGreetMetaForm
            id={mg.id}
            single={mg.single}
            label={mg.label}
            venue={mg.venue}
            edition={mg.edition}
            pairMember={mg.pairMember}
            isReal={mg.format === "real"}
          />
          <PreviewForm id={mg.id} outfit={mg.previewOutfit} sources={previewSources} upcoming={mg.date >= todayJst()} />
        </div>
      </section>
    );
  }
  const live = await getLive(user, id);
  if (!live) return null;
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xs font-semibold text-slate-600">ライブの情報</h2>
        <Link href={`/lives/${live.id}`} className="text-[11px] text-slate-500 hover:underline">準備画面 →</Link>
      </div>
      <p className="mt-1 text-sm font-medium text-slate-800">{live.name}</p>
      <p className="text-[11px] text-slate-500">
        {livePeriodLabel(live)} · {live.performances.length} 公演
      </p>
      <LiveMetaForm id={live.id} name={live.name} note={live.note} entity={live.entity} />
    </section>
  );
}
