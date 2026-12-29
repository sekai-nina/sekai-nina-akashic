"use client";

import { ArrowLeft, ArrowRight, Check, Plus } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  addOutfitAction,
  deleteOutfitAction,
  generateOutfitSketchAction,
  moveOutfitAction,
  selectOutfitSketchAction,
  startOutfitsAction,
  updateOutfitAction,
} from "@/app/(main)/lives/[id]/outfits/actions";
import { removeFrameRefAction } from "@/app/(main)/lives/[id]/frames/actions";
import { saveSketchCropsAction } from "@/app/(main)/lives/actions";
import { PickImage } from "@/components/pick-image";
import { SketchStep, type SketchFrames } from "@/components/workflow/sketch-step";
import type { LiveOutfitView } from "@/lib/domain/live-outfits";
import { MAX_OUTFIT_NAME, MAX_OUTFIT_NOTE, MAX_OUTFIT_SCENE, pictureDone, type OutfitSongRow } from "@/lib/live/outfits";
import type { CropMap } from "@/lib/meetgreet/crop";
import type { SketchSourceAsset } from "@/lib/meetgreet/types";
import { cn } from "@/lib/utils";
import { OutfitSongs, outfitLabel } from "./outfit-songs";

export type PanelOutfit = LiveOutfitView & {
  /** 映像のコマ。コマの無い衣装・見られない人は null */
  frames: SketchFrames | null;
  /** 結び付いているコマの数 (却下したものも含む)。0 なら消せる */
  linked: number;
  /** まだ絵が無い間に見せるコマ */
  cover: string | null;
};

const field = "min-h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900";
const smallBtn = "inline-flex min-h-9 items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-40";

/**
 * ライブの衣装ごとの絵と曲 (docs/live-outfits.md)。
 * 上で 1 着選ぶ → コマを参照に入れて描く → 絵を決める → 着ていた曲を確かめる
 */
export function OutfitsPanel({ liveId, outfits, songs, performances, titles, initialId, canStart, groupHref, sources, crops, styleReference }: {
  liveId: string;
  outfits: PanelOutfit[];
  songs: OutfitSongRow[];
  performances: { date: string; label: string }[];
  titles: string[];
  initialId: string | null;
  /** まだ衣装になっていないコマがある */
  canStart: boolean;
  /** 分け方を直す画面。コマが無ければ null */
  groupHref: string | null;
  sources: SketchSourceAsset[];
  crops: CropMap;
  styleReference: { url: string | null; isDefault: boolean; canEdit: boolean };
}) {
  const done = (o: LiveOutfitView) => pictureDone(o) && o.songsChecked;
  // 選んでいなければ、まだ済んでいない最初の衣装。途中で済んでも、勝手に次の衣装へ移らない
  const [chosen, setChosen] = useState<string | null>(() => initialId ?? outfits.find((o) => !done(o))?.id ?? null);
  const [songsDirty, setSongsDirty] = useState(false);
  const [nameDirty, setNameDirty] = useState(false);
  /** 絵を作っている衣装。切り替えて戻っても、もう一度作らせない (費用がかかる) */
  const making = useRef(new Set<string>());
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const outfit = outfits.find((o) => o.id === chosen) ?? outfits.find((o) => !done(o)) ?? outfits[0];
  /** 一度開いた衣装。絵の欄を隠すだけにして、書きかけの指示・選んだ写真・知らせを残す */
  const [opened, setOpened] = useState<string[]>([]);
  if (outfit && !opened.includes(outfit.id)) setOpened([...opened, outfit.id]);

  const dirty = songsDirty || nameDirty;
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [dirty]);
  function choose(id: string) {
    if (id === outfit?.id) return;
    // 曲の直しは残るが、名前と注記は消える
    if (nameDirty && !confirm("名前か注記がまだ保存されていません。保存せずに別の衣装へ移りますか？")) return;
    setNameDirty(false);
    setChosen(id);
  }
  async function generate(id: string, options: Parameters<typeof generateOutfitSketchAction>[2]) {
    if (making.current.has(id)) return { ok: false as const, error: "この衣装の絵は、いま作っています。1〜2 分待ってから見てください" };
    making.current.add(id);
    try {
      return await generateOutfitSketchAction(liveId, id, options);
    } finally {
      making.current.delete(id);
    }
  }

  function run(work: () => Promise<{ ok: true; outfitId?: string } | { ok: false; error: string }>) {
    setError(null);
    startTransition(async () => {
      const res = await work().catch(() => ({ ok: false as const, error: "通信に失敗しました" }));
      if (!res.ok) setError(res.error);
      else if (res.outfitId) setChosen(res.outfitId);
    });
  }

  const start = canStart && (
    <button type="button" disabled={pending} onClick={() => run(() => startOutfitsAction(liveId))} className="min-h-11 w-full rounded-full bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 sm:w-fit">
      {pending ? "作っています…" : outfits.length === 0 ? "映像のコマから衣装の一覧を作る" : "まだ一覧に無い衣装を足す"}
    </button>
  );
  const problem = error && <p role="alert" className="text-xs text-red-700">{error}</p>;

  if (!outfit) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-slate-500">衣装ごとに、縦長の絵と着ていた曲を持てます。一覧を作っても、費用はかかりません。</p>
        <div className="flex flex-wrap items-center gap-2">
          {start}
          <button type="button" disabled={pending} onClick={() => run(() => addOutfitAction(liveId))} className={cn(smallBtn, "min-h-11")}><Plus size={14} aria-hidden /> 衣装を 1 着足す</button>
        </div>
        {problem}
      </div>
    );
  }

  const at = outfits.indexOf(outfit);
  return (
    <div className="@container space-y-3">
      <p role="status" className="text-sm text-slate-700">
        <span className="font-semibold tabular-nums">{outfits.filter(done).length} / {outfits.length} 着が済み</span>
        <span className="ml-2 text-xs tabular-nums text-slate-500">絵 {outfits.filter(pictureDone).length}・曲 {outfits.filter((o) => o.songsChecked).length}</span>
      </p>
      {start}
      <ul className="grid grid-cols-4 gap-2 @[34rem]:grid-cols-7" aria-label="衣装 (着た順)">
        {outfits.map((o) => {
          const url = o.sketchUrl ?? o.candidates[0]?.url ?? o.cover;
          return (
            <li key={o.id} className="min-w-0">
              <PickImage on={o.id === outfit.id} onToggle={() => choose(o.id)} label={outfitLabel(o)} className="border border-slate-200">
                {url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={url} alt="" loading="lazy" decoding="async" className="aspect-[2/3] w-full bg-white object-contain" />
                ) : (
                  <span className="flex aspect-[2/3] items-center justify-center bg-slate-50 text-[0.72rem] text-slate-400">絵なし</span>
                )}
              </PickImage>
              <p className="mt-0.5 truncate text-xs font-semibold text-slate-900">{o.no} {o.name}</p>
              <p className="flex flex-wrap gap-x-1.5 text-[0.72rem]">
                <Mark on={pictureDone(o)} text={o.hidePicture ? "絵なし" : "絵"} /> <Mark on={o.songsChecked} text="曲" />
              </p>
            </li>
          );
        })}
      </ul>
      {problem}

      <section aria-label={outfitLabel(outfit)} className="space-y-4 rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-slate-900">衣装 {outfit.no}</h3>
          <div className="flex gap-1.5">
            <button type="button" disabled={pending || at === 0} onClick={() => { setChosen(outfit.id); run(() => moveOutfitAction(liveId, outfit.id, -1)); }} aria-label="着た順を 1 つ前へ" className={smallBtn}><ArrowLeft size={14} aria-hidden /> 前へ</button>
            <button type="button" disabled={pending || at === outfits.length - 1} onClick={() => { setChosen(outfit.id); run(() => moveOutfitAction(liveId, outfit.id, 1)); }} aria-label="着た順を 1 つ後ろへ" className={smallBtn}>後ろへ <ArrowRight size={14} aria-hidden /></button>
          </div>
        </div>
        <NameForm key={`${outfit.id}:${outfit.name}:${outfit.note}:${outfit.hidePicture}:${outfit.scene}`} liveId={liveId} outfit={outfit} onDirty={setNameDirty} />

        <div>
          <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900">1. 絵 <Mark on={pictureDone(outfit)} text={outfit.hidePicture ? "出さない" : outfit.sketchKey ? "確定" : "まだ"} /></h4>
          <label className="mb-2 flex min-h-11 cursor-pointer items-center gap-2 text-sm text-slate-800">
            <input
              type="checkbox"
              checked={outfit.hidePicture}
              // 名前の欄を作り直すので、書きかけがある間は押せない
              disabled={pending || nameDirty}
              onChange={(e) => { const hidePicture = e.target.checked; setChosen(outfit.id); run(() => updateOutfitAction(liveId, outfit.id, { hidePicture })); }}
              className="h-5 w-5 shrink-0 accent-slate-900"
            />
            記事に絵を出さない（名前と曲だけ載せる）
          </label>
          {nameDirty && <p className="mb-2 text-xs text-slate-500">先に、上の「保存」を押してください</p>}
          {outfit.hidePicture && (
            <p className="text-xs text-slate-600">絵を決めなくても、曲を確かめれば済みになります。{outfit.sketchKey ? "決めた絵は残っているので、いつでも戻せます。" : ""}</p>
          )}
          {outfits.filter((o) => o.id === outfit.id || opened.includes(o.id)).map((o) => (
            <div key={o.id} hidden={o.id !== outfit.id || o.hidePicture}>
              <SketchStep
                owner={{ kind: "live", id: liveId }}
                outfitId={o.id}
                actions={{
                  saveExtraPrompt: (extraSketchPrompt) => updateOutfitAction(liveId, o.id, { extraSketchPrompt }),
                  generate: (options) => generate(o.id, options),
                  saveCrops: (changes) => saveSketchCropsAction(liveId, changes),
                  select: (key) => selectOutfitSketchAction(liveId, o.id, key),
                  removeFrame: (frameId) => removeFrameRefAction(liveId, frameId),
                }}
                sources={sources}
                candidates={o.candidates}
                selectedKey={o.sketchKey}
                extraPrompt={o.extraPrompt}
                crops={crops}
                refs={[]}
                frames={o.frames}
                styleReference={styleReference}
                confirmCost
              />
            </div>
          ))}
        </div>

        <div className="border-t border-slate-200 pt-3">
          <h4 className="mb-1 flex items-center gap-2 text-sm font-semibold text-slate-900">2. 着ていた曲 <Mark on={outfit.songsChecked} text={outfit.songsChecked ? "確かめた" : "下書き"} /></h4>
          <OutfitSongs dirty={songsDirty} onDirty={setSongsDirty} liveId={liveId} outfit={outfit} outfits={outfits} songs={songs} performances={performances} titles={titles} />
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending} onClick={() => run(() => addOutfitAction(liveId))} className={smallBtn}><Plus size={14} aria-hidden /> 衣装を 1 着足す</button>
        {groupHref && <a href={groupHref} className={smallBtn}>衣装の分け方を直す</a>}
        {outfit.linked === 0 && (
          <button
            type="button"
            // 曲の直しが残ったまま消すと、直しの行き先が無くなる
            disabled={pending || songsDirty}
            title={songsDirty ? "曲の直しを保存すると消せます" : undefined}
            onClick={() => { if (confirm(`${outfitLabel(outfit)} を消しますか？\n曲は「衣装が分からない曲」に戻ります。`)) run(() => deleteOutfitAction(liveId, outfit.id)); }}
            className={cn(smallBtn, "text-rose-700")}
          >
            衣装 {outfit.no} を消す
          </button>
        )}
      </div>
    </div>
  );
}

function Mark({ on, text }: { on: boolean; text: string }) {
  return (
    <span className={cn("inline-flex items-center gap-0.5 whitespace-nowrap text-[0.72rem]", on ? "font-semibold text-emerald-700" : "text-slate-500")}>
      {on ? <Check size={11} strokeWidth={3} aria-hidden /> : <span aria-hidden>・</span>}
      {text}
      {(text === "絵" || text === "曲") && <span className="sr-only">{on ? "は済み" : "はまだ"}</span>}
    </span>
  );
}

function NameForm({ liveId, outfit, onDirty }: { liveId: string; outfit: LiveOutfitView; onDirty: (dirty: boolean) => void }) {
  const [name, setName] = useState(outfit.name);
  const [note, setNote] = useState(outfit.note);
  const [scene, setScene] = useState(outfit.scene);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const dirty = name !== outfit.name || note !== outfit.note || scene !== outfit.scene;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  return (
    <form
      className="grid gap-2 @[34rem]:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          const res = await updateOutfitAction(liveId, outfit.id, { name, note, scene }).catch(() => ({ ok: false as const, error: "通信に失敗しました" }));
          setError(res.ok ? null : res.error);
        });
      }}
    >
      <label className="block text-xs text-slate-600">
        名前（空でよい）
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_OUTFIT_NAME} placeholder="例: チェックのワンピース" className={cn(field, "mt-1")} />
      </label>
      <label className="block text-xs text-slate-600">
        注記（空でよい。サイトにも出ます）
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={MAX_OUTFIT_NOTE} placeholder="例: 足元は未確認" className={cn(field, "mt-1")} />
      </label>
      {outfit.hidePicture && (
        <label className="block text-xs text-slate-600">
          見出し（空でよい。絵の代わりに出る短い言葉）
          <input value={scene} onChange={(e) => setScene(e.target.value)} maxLength={MAX_OUTFIT_SCENE} placeholder="例: アンコール" className={cn(field, "mt-1")} />
        </label>
      )}
      {(dirty || error) && (
        <div className="flex items-center gap-2 @[34rem]:col-span-2">
          <button type="submit" disabled={pending} className={cn(smallBtn, "border-slate-900 font-semibold text-slate-900")}>{pending ? "保存中…" : outfit.hidePicture ? "名前・注記・見出しを保存" : "名前と注記を保存"}</button>
          {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
        </div>
      )}
    </form>
  );
}
