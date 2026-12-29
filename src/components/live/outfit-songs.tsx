"use client";

import { ArrowDown, ArrowUp, Check, Plus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { saveOutfitSongsAction, uncheckOutfitSongsAction } from "@/app/(main)/lives/[id]/outfits/actions";
import type { LiveOutfitView } from "@/lib/domain/live-outfits";
import { groupByPerformance, performanceKey, performanceName, songsVersion, type OutfitSong, type OutfitSongRow } from "@/lib/live/outfits";
import { cn } from "@/lib/utils";

type Row = OutfitSong & { key: string };

const iconBtn = "inline-flex h-9 w-8 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 disabled:opacity-30";
const field = "min-h-9 min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900";

const toRows = (songs: OutfitSongRow[]): Row[] => songs.map((s) => ({ outfitId: s.outfitId, date: s.date, label: s.label, title: s.title, unsure: s.unsure, key: s.id }));

export const outfitLabel = (o: Pick<LiveOutfitView, "no" | "name">) => `衣装 ${o.no}${o.name ? ` ${o.name}` : ""}`;

/**
 * 選んだ衣装を着ていた曲。まずその衣装の行だけを見せ、全部の流れは押して開く。
 * 直しは押すまで保存しない (衣装を切り替えても、この部品が残る間は消えない)
 */
export function OutfitSongs({ liveId, outfit, outfits, songs, performances, titles, dirty, onDirty }: {
  liveId: string;
  outfit: LiveOutfitView;
  outfits: LiveOutfitView[];
  songs: OutfitSongRow[];
  performances: { date: string; label: string }[];
  /** 曲名の候補 (このライブのセトリ) */
  titles: string[];
  /** まだ保存していない直しがある。保存か読み直しまで、親が衣装を消させない */
  dirty: boolean;
  onDirty: (dirty: boolean) => void;
}) {
  const [rows, setRows] = useState<Row[]>(() => toRows(songs));
  // 直しの元にした版。直しが無い間だけ、保存や分け直しで変わったものに合わせる
  const [base, setBase] = useState(songsVersion(songs));
  if (!dirty && base !== songsVersion(songs)) {
    setBase(songsVersion(songs));
    setRows(toRows(songs));
  }
  const [all, setAll] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  // 公演に無い日付の曲があっても選べるようにする (公演の日付をあとで直したとき)
  const days = groupByPerformance([...performances, ...rows].map(({ date, label }) => ({ date, label })));
  const [chosenDay, setDay] = useState("");
  const day = days.some((d) => d.key === chosenDay) ? chosenDay : (days[0]?.key ?? "");
  const [title, setTitle] = useState("");

  const change = (next: Row[]) => {
    setRows(next);
    onDirty(true);
    setMsg(null);
  };
  const patch = (key: string, p: Partial<OutfitSong>) => change(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  function move(key: string, by: -1 | 1) {
    const at = rows.findIndex((r) => r.key === key);
    // 同じ公演の、1 つ前・次の行と入れ替える
    let to = at + by;
    while (rows[to] && performanceKey(rows[to]) !== performanceKey(rows[at])) to += by;
    if (!rows[to]) return;
    const next = [...rows];
    [next[at], next[to]] = [next[to], next[at]];
    change(next);
  }
  function add() {
    const to = days.find((d) => d.key === day);
    if (!to || !title.trim()) return;
    const row: Row = { outfitId: outfit.id, date: to.date, label: to.label, title: title.trim(), unsure: false, key: crypto.randomUUID() };
    // その日の、この衣装の最後の曲のあと。無ければその日の最後
    const last = rows.findLastIndex((r) => performanceKey(r) === day && r.outfitId === outfit.id);
    const next = [...rows];
    next.splice(last < 0 ? rows.length : last + 1, 0, row);
    change(next);
    setTitle("");
  }
  function save(check: string | null) {
    startTransition(async () => {
      const res = await saveOutfitSongsAction(liveId, { songs: rows.map(({ key: _, ...r }) => r), seen: base, check }).catch(() => ({ ok: false as const, error: "通信に失敗しました" }));
      if (!res.ok) return setMsg({ text: res.error, bad: true });
      onDirty(false);
      setMsg({ text: check ? `${outfitLabel(outfit)} の曲を確かめました` : "保存しました" });
    });
  }
  function uncheck() {
    startTransition(async () => {
      const res = await uncheckOutfitSongsAction(liveId, outfit.id).catch(() => ({ ok: false as const, error: "通信に失敗しました" }));
      setMsg(res.ok ? { text: "まだ確かめていない印に戻しました" } : { text: res.error, bad: true });
    });
  }

  const own = rows.filter((r) => r.outfitId === outfit.id);
  const unknown = rows.filter((r) => r.outfitId === null);

  const list = (shown: Row[], order: boolean) =>
    groupByPerformance(shown, performances).map((g) => (
      <div key={g.key} className="mt-2">
        <h5 className="text-xs font-semibold tabular-nums text-slate-600">{performanceName(g)}</h5>
        <ul className="divide-y divide-slate-100">
          {g.rows.map((r, i) => (
            <li key={r.key} className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5", order && r.outfitId === outfit.id && "bg-blue-50")}>
              <span className="min-w-32 flex-1 text-sm text-slate-900 [overflow-wrap:anywhere]">{r.title}</span>
              <span className="flex max-w-full items-center gap-1">
                <select
                  value={r.outfitId ?? ""}
                  onChange={(e) => patch(r.key, e.target.value ? { outfitId: e.target.value } : { outfitId: null, unsure: false })}
                  aria-label={`${r.title} の衣装`}
                  className={cn(field, "w-32")}
                >
                  <option value="">分からない</option>
                  {outfits.map((o) => <option key={o.id} value={o.id}>{outfitLabel(o)}</option>)}
                </select>
                {r.outfitId && (
                  <button
                    type="button"
                    aria-pressed={r.unsure}
                    onClick={() => patch(r.key, { unsure: !r.unsure })}
                    aria-label={`${r.title} の衣装に自信なし`}
                    className={cn("min-h-9 shrink-0 rounded-full border px-2 text-xs", r.unsure ? "border-amber-400 bg-amber-50 font-semibold text-amber-900" : "border-slate-200 text-slate-400")}
                  >
                    自信なし
                  </button>
                )}
                {order && (
                  <>
                    <button type="button" disabled={i === 0} onClick={() => move(r.key, -1)} aria-label={`${r.title} を前へ`} className={iconBtn}><ArrowUp size={14} aria-hidden /></button>
                    <button type="button" disabled={i === g.rows.length - 1} onClick={() => move(r.key, 1)} aria-label={`${r.title} を後ろへ`} className={iconBtn}><ArrowDown size={14} aria-hidden /></button>
                  </>
                )}
                <button type="button" onClick={() => change(rows.filter((x) => x.key !== r.key))} aria-label={`${r.title} の行を消す`} className={iconBtn}><X size={14} aria-hidden /></button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    ));

  return (
    // 保存している間の直しは残らないので、触れなくする
    <fieldset disabled={pending} className="min-w-0">
      {all ? (
        <>
          <p className="text-xs text-slate-500">全部の曲を、披露した順に並べています。青い行がこの衣装です。</p>
          {list(rows, true)}
        </>
      ) : (
        <>
          {own.length > 0 ? list(own, false) : <p className="text-sm text-slate-500">この衣装の曲はまだありません。下で足せます。</p>}
          {unknown.length > 0 && (
            <details className="mt-3 rounded-md border border-slate-200 px-3 py-1">
              <summary className="min-h-9 cursor-pointer py-2 text-sm text-slate-700">衣装が分からない曲 {unknown.length} 曲</summary>
              {list(unknown, false)}
            </details>
          )}
        </>
      )}
      <button type="button" onClick={() => setAll(!all)} className="min-h-9 text-xs text-indigo-700 hover:underline">
        {all ? "この衣装の曲だけにする" : "全部の曲の流れを見る・順番を直す"}
      </button>

      <div className="mt-1 flex flex-wrap items-center gap-2">
        <select value={day} onChange={(e) => setDay(e.target.value)} aria-label="足す曲の公演" className={field}>
          {days.map((d) => <option key={d.key} value={d.key}>{performanceName(d)}</option>)}
        </select>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }}
          list={`outfit-titles-${liveId}`}
          placeholder="曲名"
          aria-label="足す曲名"
          className={cn(field, "w-40 flex-1")}
        />
        <datalist id={`outfit-titles-${liveId}`}>{titles.map((t) => <option key={t} value={t} />)}</datalist>
        <button type="button" onClick={add} disabled={!title.trim() || !day} className="inline-flex min-h-9 items-center gap-1 rounded-full border border-slate-300 px-3 text-sm text-slate-800 hover:bg-slate-50 disabled:opacity-50">
          <Plus size={14} aria-hidden /> 足す
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {outfit.songsChecked && !dirty ? (
          <>
            <span className="inline-flex min-h-9 items-center gap-1 text-sm font-semibold text-emerald-700"><Check size={15} aria-hidden /> 曲は確かめました</span>
            <button type="button" disabled={pending} onClick={uncheck} className="min-h-9 text-xs text-slate-500 hover:underline disabled:opacity-50">取り消す</button>
          </>
        ) : (
          <button type="button" disabled={pending || own.length === 0} onClick={() => save(outfit.id)} className="min-h-11 rounded-full bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50">
            {pending ? "保存中…" : "曲はこれで合っている"}
          </button>
        )}
        {dirty && (
          <button type="button" disabled={pending} onClick={() => save(null)} className="min-h-11 rounded-full border border-slate-300 px-4 text-sm text-slate-800 hover:bg-slate-50 disabled:opacity-50">
            直しだけ保存
          </button>
        )}
      </div>
      <p role="status" className={cn("mt-1 min-h-5 text-xs", msg?.bad ? "text-red-700" : "text-slate-600")}>{msg?.text ?? (dirty ? "まだ保存していない直しがあります" : "")}</p>
    </fieldset>
  );
}
