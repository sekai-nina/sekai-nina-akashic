"use client";

import { Loader2, Quote, Sparkles } from "lucide-react";
import type { WatchNoteView } from "@/lib/domain/watch-notes";
import { formatTime } from "@/lib/video/watch";
import { footnoteMark } from "@/lib/articles/footnotes";
import { useStudio } from "../studio-context";
import { fitanActions } from "@/components/fitan/store";
import { askPreset } from "@/lib/article-workflow/shape-guide";
import { useCanAskFitan } from "./ask-entry";
import type { StudioInsert } from "./materials-pane";
import type { WatchNotesStore } from "./use-watch-notes";
import type { WatchTarget } from "./watch-tab";
import { WatchNoteCard } from "./watch-tab";

/**
 * 作業台の「メモ」タブ (`docs/article-studio-design.md` の「見返しメモ」)。
 * 見返しながら残したメモを動画ごと・時刻順に並べ、書くときに使う:
 * - 「▶ 12:34 から見る」: 「動画を見る」タブでその時刻から再生する
 * - 「本文に脚注 [n] だけ入れる」/「字幕の文を引用で入れる」: 動画の出典 (1 本につき 1 つ) の番号に時刻を付けて
 *   `^[n@12:34]` を入れる。記事の下の出典は 1 行で、本文で使った時刻がその下に並ぶ
 * - 「AI に渡す」で選び、ふぃたん (使えなければ「AI に頼む」) に渡す (前後 15 秒の字幕もあわせて渡る)
 */
export function NotesTab({
  notes,
  articleId,
  editable,
  insert,
  onWatch,
}: {
  notes: WatchNotesStore;
  articleId: string | null;
  editable: boolean;
  insert: StudioInsert;
  onWatch: (target: WatchTarget) => void;
}) {
  const studio = useStudio();
  const canAsk = useCanAskFitan();
  const chosen = new Set((studio?.assistNotes ?? []).map((n) => n.id));
  // 記事がまだ無くても、本文のエディタはある (最初の保存で記事を作る)。脚注・引用・AI はいつでも使える
  const canWrite = editable && (!!articleId || insert.unsaved);

  function toggle(n: WatchNoteView, title: string) {
    if (!studio) return;
    const list = studio.assistNotes;
    studio.setAssistNotes(chosen.has(n.id) ? list.filter((x) => x.id !== n.id) : [...list, { id: n.id, label: `${formatTime(n.sec)} ${title}` }]);
  }

  function put(n: WatchNoteView, quote: boolean) {
    insert.insertScene(
      { key: `n:${n.id}:${quote ? "q" : "f"}`, assetId: n.assetId, label: n.sourceLabel, url: n.sourceUrl ?? undefined },
      (no) => (quote ? `\n> ${n.line}${footnoteMark(no, n.sec)}\n` : footnoteMark(no, n.sec)),
      (no) => studio?.notify(`本文に${quote ? "引用と" : ""} [${no}]（${formatTime(n.sec)}）を入れました`)
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xs font-semibold text-slate-500">見返しメモ {notes.count}</h2>
        {canWrite && (
          <button
            type="button"
            disabled={chosen.size === 0}
            onClick={() => {
              if (canAsk) return fitanActions.compose(askPreset({ title: "", template: null, body: "", selected: false, notes: chosen.size, materials: 0, changed: false }));
              studio?.showPane("body");
              studio?.notify("「AI に頼む」にメモを渡しました");
              requestAnimationFrame(() =>
                document.querySelector('[aria-label="AI に頼む"]')?.scrollIntoView({ block: "start", behavior: "smooth" })
              );
            }}
            className="ml-auto inline-flex h-8 items-center gap-1 rounded-full bg-indigo-600 px-2.5 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Sparkles size={12} /> {canAsk ? "選んだメモで、ふぃたんに頼む" : "選んだメモを「AI に頼む」に渡す"}{chosen.size ? `（${chosen.size}）` : ""}
          </button>
        )}
      </div>
      {canWrite && chosen.size > 0 && (
        <p className="text-[0.72rem] text-indigo-700">{canAsk ? "選んだメモは、ふぃたんの入力欄の上に並びます。" : "選んだメモは本文の上の「AI に頼む」に並んでいます。"}メモの時刻の前後 15 秒の字幕もあわせて渡ります</p>
      )}
      {insert.error && <p className="text-[0.72rem] text-red-700">{insert.error}</p>}
      {notes.error && <p className="text-[0.72rem] text-red-700">{notes.error}</p>}
      {notes.groups === null ? (
        <p className="flex items-center gap-1 text-[0.72rem] text-slate-400">
          <Loader2 size={12} className="animate-spin" /> 読み込み中…
        </p>
      ) : notes.groups.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center text-xs text-slate-500">
          まだメモはありません。素材・検索の「▶ 動画を見る」で動画を開き、気になった所で「ここでメモ（止めて書く）」
        </div>
      ) : (
        notes.groups.map((g) => (
          <section key={g.assetId} className="space-y-1.5">
            <h3 className="text-[0.72rem] font-medium text-slate-700 line-clamp-2 break-all">
              {g.title} <span className="font-normal text-slate-400">{g.notes.length} 件</span>
            </h3>
            <ul className="space-y-1.5">
              {g.notes.map((n) => (
                <WatchNoteCard
                  key={n.id}
                  note={n}
                  onSeek={() => onWatch({ assetId: g.assetId, title: g.title, startAt: n.sec, nonce: Date.now() })}
                >
                  {canWrite && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!insert.canInsert}
                        onClick={() => put(n, false)}
                        className="inline-flex h-7 items-center gap-0.5 rounded-full border border-slate-300 px-2 text-[0.72rem] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {insert.pendingKey === `n:${n.id}:f` && <Loader2 size={10} className="animate-spin" />}
                        本文に脚注 [n] だけ入れる
                      </button>
                      <button
                        type="button"
                        disabled={!insert.canInsert || !n.line}
                        title={n.line ? undefined : "この時刻の字幕がありません"}
                        onClick={() => put(n, true)}
                        className="inline-flex h-7 items-center gap-0.5 rounded-full border border-slate-300 px-2 text-[0.72rem] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {insert.pendingKey === `n:${n.id}:q` ? <Loader2 size={10} className="animate-spin" /> : <Quote size={10} />}
                        字幕の文を引用で入れる
                      </button>
                      <label className="ml-auto inline-flex h-7 cursor-pointer items-center gap-1 rounded px-1 text-[0.72rem] text-indigo-700 hover:bg-indigo-50">
                        <input type="checkbox" checked={chosen.has(n.id)} onChange={() => toggle(n, g.title)} className="accent-indigo-600" />
                        AI に渡す
                      </label>
                    </div>
                  )}
                </WatchNoteCard>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
