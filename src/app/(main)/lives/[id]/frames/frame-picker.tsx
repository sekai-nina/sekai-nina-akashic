"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";
import { frameDay, frameTime, initialPick, outfitNumbers, outfitSongs, PRESELECT_PER_OUTFIT, splitFromSong, type LiveFrameView } from "@/lib/live/frames";
import { PickImage } from "@/components/pick-image";
import { cn } from "@/lib/utils";
import { mergeOutfitAction, rejectFrameAction, setFrameRefsAction, splitOutfitAction } from "./actions";

type Result = { ok: true } | { ok: false; error: string };

const textBtn = "min-h-9 px-2 text-xs text-indigo-700 hover:underline disabled:opacity-50";
const boxBtn = "inline-flex min-h-11 items-center justify-center gap-1 rounded-full border border-slate-300 bg-white px-3 text-sm text-slate-800 hover:bg-slate-50 disabled:opacity-50";

/** 衣装ごとの候補を並べ、使うものを選んで「参照に入れる」。選ぶ・外すは押すまで保存しない (分け方と「違う人」はすぐ保存する) */
export function FramePicker({ liveId, outfitId, groupOnly, frames, max, next }: { liveId: string; /** 衣装 1 着の分だけを選ぶとき */ outfitId?: string; /** 分け方だけを直す (参照は衣装ごとに選ぶ) */ groupOnly?: boolean; frames: LiveFrameView[]; max: number; next: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(groupOnly ? [] : initialPick(frames, max)));
  const [zoomed, setZoomed] = useState<string | null>(null);

  const usable = useMemo(() => frames.filter((f) => !f.rejected), [frames]);
  const outfits = useMemo(
    () => outfitNumbers(usable).map((no) => {
      const all = usable.filter((f) => f.outfit === no);
      const sure = all.filter((f) => !f.unsure);
      return { no, sure, songs: outfitSongs(sure.length > 0 ? sure : all) };
    }),
    [usable]
  );
  const unsure = usable.filter((f) => f.unsure);
  const rejected = frames.filter((f) => f.rejected);
  const hadRefs = frames.some((f) => f.isRef);
  const chosen = usable.filter((f) => picked.has(f.id));
  const over = chosen.length - max;

  function toggle(id: string) {
    setPicked((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  }
  function run(work: () => Promise<Result>, done?: () => void) {
    setError(null);
    startTransition(async () => {
      const res = await work().catch(() => ({ ok: false as const, error: "通信に失敗しました" }));
      if (!res.ok) setError(res.error);
      else done?.();
    });
  }
  function reject(id: string, value: boolean) {
    setZoomed(null);
    run(() => rejectFrameAction(liveId, id, value), () => {
      if (value) setPicked((s) => new Set([...s].filter((x) => x !== id)));
    });
  }

  const cells = (list: LiveFrameView[]) => (
    <ul className="grid grid-cols-3 gap-2 @[30rem]:grid-cols-5">
      {list.map((f) => <Cell key={f.id} frame={f} on={picked.has(f.id)} onToggle={groupOnly ? null : () => toggle(f.id)} onZoom={() => setZoomed(f.id)} />)}
    </ul>
  );
  const zoomedFrame = usable.find((f) => f.id === zoomed);
  // 前・次は、画面に並んでいる順に、同じ欄の中だけを送る
  const strip = zoomedFrame?.unsure ? unsure : outfits.flatMap((o) => o.sure);

  return (
    <div>
      {/* 列の数はこの欄の幅で決める (狭いタブレット幅で、丸と拡大のボタンが重ならないように) */}
      <div className="@container rounded-lg border border-slate-200 bg-white p-3 sm:p-4">
        {outfits.map((o, i) => {
          const on = o.sure.filter((f) => picked.has(f.id));
          return (
            <section key={o.no} aria-label={`衣装 ${o.no}`} className={cn(i > 0 && "mt-4 border-t border-slate-200 pt-4")}>
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-slate-900">衣装 {o.no}</h2>
                  <p className="text-xs text-slate-500">{o.songs.join("／")}</p>
                </div>
                <div className="flex shrink-0 gap-2 sm:gap-3">
                  {i > 0 && (
                    <button type="button" disabled={pending} onClick={() => run(() => mergeOutfitAction(liveId, o.no))} className={cn(textBtn, "text-slate-500")}>
                      上とまとめる
                    </button>
                  )}
                  {!groupOnly && o.sure.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPicked((s) => {
                          const n = new Set(s);
                          if (on.length > 0) for (const f of o.sure) n.delete(f.id);
                          else for (const f of o.sure.slice(0, PRESELECT_PER_OUTFIT)) n.add(f.id);
                          return n;
                        })
                      }
                      className={textBtn}
                    >
                      {on.length > 0 ? "全部外す" : `${Math.min(PRESELECT_PER_OUTFIT, o.sure.length)} 枚選ぶ`}
                    </button>
                  )}
                </div>
              </div>
              {o.sure.length > 0 ? cells(o.sure) : <p className="text-xs text-slate-500">確かなコマがありません。下の「自信がないコマ」にあります</p>}
            </section>
          );
        })}
        {unsure.length > 0 && (
          <details className="mt-4 border-t border-slate-200 pt-2">
            <summary className="min-h-9 cursor-pointer py-2 text-sm text-slate-700">本人か自信がないコマ {unsure.length} 枚</summary>
            {cells(unsure)}
          </details>
        )}
        {rejected.length > 0 && (
          <details className="mt-2 border-t border-slate-200 pt-2">
            <summary className="min-h-9 cursor-pointer py-2 text-sm text-slate-500">「違う人・使えない」にしたコマ {rejected.length} 枚</summary>
            <ul className="grid grid-cols-3 gap-2 @[30rem]:grid-cols-5">
              {rejected.map((f) => (
                <li key={f.id} className="text-center">
                  <FrameImage frame={f} className="opacity-50" />
                  <button type="button" disabled={pending} onClick={() => reject(f.id, false)} className={textBtn}>候補に戻す</button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {/* スマホは下のタブの上に出す */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-4 border-t border-slate-200 bg-white/95 px-4 py-2 backdrop-blur max-md:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] md:mx-0 md:rounded-lg md:border">
        {error && <p role="alert" className="mb-1 text-xs text-red-700">{error}</p>}
        <div className="flex items-center justify-between gap-3">
          <p role="status" className={cn("text-sm tabular-nums", over > 0 ? "font-semibold text-red-700" : "text-slate-700")}>
            {groupOnly ? <span className="font-semibold">衣装 {outfits.length} 着</span> : <><span className="font-semibold">選択中 {chosen.length} / {max} 枚</span>・{new Set(chosen.map((f) => f.outfit)).size} 着</>}{over > 0 && `（${over} 枚外してください）`}
          </p>
          {groupOnly ? (
            <a href={next} className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800">スケッチへ戻る</a>
          ) : <button
            type="button"
            disabled={pending || over > 0 || (chosen.length === 0 && !hadRefs)}
            onClick={() => run(() => setFrameRefsAction(liveId, chosen.map((f) => f.id), outfitId), () => router.push(next))}
            className="min-h-11 shrink-0 rounded-full bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {pending ? "保存中…" : chosen.length === 0 && hadRefs ? "参照から全部外す" : "参照に入れる"}
          </button>}
        </div>
      </div>

      {zoomedFrame && (
        <ZoomDialog
          frame={zoomedFrame}
          strip={strip}
          on={picked.has(zoomedFrame.id)}
          pending={pending}
          canSplit={!zoomedFrame.unsure && splitFromSong(frames, zoomedFrame.id) !== null}
          onMove={setZoomed}
          onClose={() => setZoomed(null)}
          onToggle={groupOnly ? null : () => { toggle(zoomedFrame.id); setZoomed(null); }}
          onReject={() => reject(zoomedFrame.id, true)}
          onSplit={() => { setZoomed(null); run(() => splitOutfitAction(liveId, zoomedFrame.id)); }}
        />
      )}
    </div>
  );
}

const label = (f: LiveFrameView) => `${frameDay(f.date)} ${frameTime(f.atMs)} ${f.song}`;

function FrameImage({ frame, className, decorative }: { frame: LiveFrameView; className?: string; decorative?: boolean }) {
  return frame.thumbUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={frame.thumbUrl} alt={decorative ? "" : label(frame)} loading="lazy" decoding="async" className={cn("aspect-[2/3] w-full bg-slate-100 object-cover", className)} />
  ) : (
    <span className="flex aspect-[2/3] items-center justify-center bg-slate-100 px-1 text-center text-[0.72rem] text-slate-500">画像を読めません</span>
  );
}

function Cell({ frame, on, onToggle, onZoom }: { frame: LiveFrameView; on: boolean; onToggle: (() => void) | null; onZoom: () => void }) {
  return (
    <li className="relative min-w-0">
      {onToggle ? (
        <PickImage on={on} onToggle={onToggle} label={`${label(frame)} を選ぶ`} large>
          <FrameImage frame={frame} decorative />
        </PickImage>
      ) : (
        <FrameImage frame={frame} decorative className="rounded-md" />
      )}
      <button type="button" onClick={onZoom} aria-label={`${label(frame)} を大きく見る`} className="absolute right-1.5 top-1.5 inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-slate-700 shadow-sm hover:bg-white">
        <Maximize2 size={14} aria-hidden />
      </button>
      <p className="mt-0.5 text-[0.72rem] leading-snug text-slate-600">
        <span className="font-semibold tabular-nums text-slate-900">{frameDay(frame.date)} {frameTime(frame.atMs)}</span> {frame.song}
      </p>
    </li>
  );
}

/** 全体のコマと、使う範囲 (枠の外は暗くする)。Esc・枠の外・「閉じる」で閉じる */
function ZoomDialog({ frame, strip, on, pending, canSplit, onMove, onClose, onToggle, onReject, onSplit }: {
  frame: LiveFrameView;
  strip: LiveFrameView[];
  on: boolean;
  pending: boolean;
  canSplit: boolean;
  onMove: (id: string) => void;
  onClose: () => void;
  onToggle: (() => void) | null;
  onReject: () => void;
  onSplit: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    const opener = document.activeElement;
    if (d && !d.open) d.showModal();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  const i = strip.findIndex((f) => f.id === frame.id);
  const move = (d: number) => onMove(strip[(i + d + strip.length) % strip.length].id);
  const { x, y, w, h } = frame.rect;
  return (
    <dialog
      ref={ref}
      aria-label="コマを大きく見る"
      onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => { if (e.key === "ArrowLeft") move(-1); if (e.key === "ArrowRight") move(1); }}
      className="m-auto w-[960px] max-w-[96vw] max-h-[92dvh] overflow-y-auto rounded-xl bg-white p-0 text-slate-900 backdrop:bg-slate-950/60"
    >
      <div className="relative overflow-hidden bg-slate-950">
        {frame.fullUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={frame.id} src={frame.fullUrl} alt={label(frame)} className="block aspect-video w-full object-contain" />
        )}
        <span aria-hidden className="pointer-events-none absolute border-2 border-green-500 shadow-[0_0_0_9999px_rgba(15,23,42,0.45)]" style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }} />
      </div>
      <div className="space-y-2 p-3">
        <p className="text-sm">
          <span className="font-semibold tabular-nums">{frameDay(frame.date)} {frameTime(frame.atMs)}</span> {frame.song}
          {on && <span className="ml-2 inline-flex items-center rounded-full bg-blue-600 px-2 text-xs font-semibold leading-5 text-white">✓ 選択中</span>}
          <span className="ml-2 text-xs text-slate-500">緑の枠の中だけを使います</span>
        </p>
        <div className="flex flex-wrap justify-between gap-2">
          <div className="flex gap-2">
            <button type="button" onClick={() => move(-1)} className={boxBtn}><ChevronLeft size={15} aria-hidden /> 前</button>
            <button type="button" onClick={() => move(1)} className={boxBtn}>次 <ChevronRight size={15} aria-hidden /></button>
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={pending} onClick={onReject} className={boxBtn}>違う人・使えない</button>
            {onToggle && <button type="button" onClick={onToggle} className={cn(boxBtn, "border-slate-900 bg-slate-900 font-semibold text-white hover:bg-slate-800")}>{on ? "外す" : "選ぶ"}</button>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4">
          {canSplit && <button type="button" disabled={pending} onClick={onSplit} className={textBtn}>この曲から別の衣装にする</button>}
          <button type="button" onClick={onClose} className={textBtn}>閉じる</button>
        </div>
      </div>
    </dialog>
  );
}
