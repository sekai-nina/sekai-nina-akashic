"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, Loader2, Pencil, Play, Search, SquarePen, Timer, Trash2, X } from "lucide-react";
import { footnoteMark } from "@/lib/articles/footnotes";
import { useStudio } from "../studio-context";
import type { StudioInsert } from "./materials-pane";
import { captionLineAt, searchSegments, segmentAt, type CaptionSegment } from "@/lib/video/captions";
import { formatTime, parseTime } from "@/lib/video/watch";
import type { WatchNoteView } from "@/lib/domain/watch-notes";
import { studioWatchAction, type StudioWatch } from "./actions";
import type { WatchNotesStore } from "./use-watch-notes";

/** 見返す動画 (素材・検索の「▶ 見返す」、メモの「▶ 12:34 から見る」から渡る) */
export interface WatchTarget {
  assetId: string;
  title: string;
  /** この時刻から再生する (メモの「▶ から見る」) */
  startAt?: number;
  /** 同じ動画で別の時刻へ飛ぶたびに変える */
  nonce?: number;
}

type Ok = Extract<StudioWatch, { ok: true }>;

/** 再生の操作口 (YouTube の埋め込みと <video> を同じ形で扱う) */
interface PlayerHandle {
  current(): number | null;
  seek(sec: number): void;
  pause(): void;
  play(): void;
  ready(): boolean;
}

/** 書いているメモ (新しく・直す) */
interface Draft {
  id: string | null;
  sec: number;
  text: string;
}

/**
 * 作業台の「見返す」タブ (`docs/article-studio-design.md` の「見返しメモ」)。
 * 1. 素材・検索の「▶ 見返す」でここに来る。YouTube は埋め込み、Drive の動画は再生用コピーで、作業台を出ずに再生する
 * 2. 気になった所で「✎ ここでメモ（止めて書く）」→ 動画が止まり、その時刻でメモの欄が開く。
 *    字幕の文は参考に添えるだけで、メモは自分の言葉で書く →「メモを残して再生に戻る」
 * 3. メモは企画に残る (DB)。企画の「メモ」タブに並び、そこから本文に脚注・引用で入れる・「AI に頼む」に渡す
 * 4. 字幕を言葉で探して、行の「ここでメモ」でもその時刻で書ける
 * 5. 「今の時刻で脚注を入れる」: 再生を止めずに 1 回押すだけで、本文のカーソル位置に `^[n@27:52]` を入れる
 *    (記事がまだ無くても入る。スマホは本文の欄へ移らず、知らせだけ出す)
 *
 * コピーが無く Drive の埋め込みで再生するときは、再生位置を読めないので、メモの欄で時刻を入れる
 */
export function WatchTab({
  target,
  editable,
  notes,
  onClose,
  insert,
  load = studioWatchAction,
}: {
  target: WatchTarget;
  editable: boolean;
  notes: WatchNotesStore;
  onClose: () => void;
  /** 本文への差し込み (「今の時刻で脚注を入れる」)。無ければボタンを出さない */
  insert?: StudioInsert;
  /** 差し替え口 (画面の確認用) */
  load?: typeof studioWatchAction;
}) {
  const [info, setInfo] = useState<Ok | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [timeText, setTimeText] = useState("");
  const player = useRef<PlayerHandle | null>(null);
  const studio = useStudio();
  /** 入れた脚注を少しのあいだ見せる */
  const [put, setPut] = useState<string | null>(null);
  useEffect(() => {
    if (!put) return;
    const t = setTimeout(() => setPut(null), 3000);
    return () => clearTimeout(t);
  }, [put]);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const { importLegacy } = notes;

  useEffect(() => {
    let alive = true;
    setInfo(null);
    setError(null);
    setDraft(null);
    load(target.assetId)
      .then((res) => {
        if (!alive) return;
        if (res.ok) setInfo(res);
        else setError(res.error);
      })
      .catch(() => alive && setError("読み込めませんでした"));
    // 以前この端末に残した印があれば、企画のメモに移す
    void importLegacy(target.assetId);
    return () => {
      alive = false;
    };
  }, [target.assetId, load, importLegacy]);

  // 「▶ 12:34 から見る」: 再生の準備ができたらその時刻へ
  useEffect(() => {
    if (target.startAt == null) return;
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      if (player.current?.ready()) {
        player.current.seek(target.startAt!);
        clearInterval(t);
      } else if (tries > 40) clearInterval(t);
    }, 250);
    return () => clearInterval(t);
  }, [target.startAt, target.nonce, info]);

  // 再生位置を表示する (0.5 秒おき)
  useEffect(() => {
    const t = setInterval(() => setNow(player.current?.current() ?? null), 500);
    return () => clearInterval(t);
  }, []);

  const rows = useMemo(() => info?.captions?.segments ?? [], [info]);
  const mine = useMemo(() => notes.groups?.find((g) => g.assetId === target.assetId)?.notes ?? [], [notes.groups, target.assetId]);
  const readsTime = !!info && (!!info.youtubeId || !!info.playbackUrl);
  const title = info?.title ?? target.title;

  const open = useCallback((d: Draft) => {
    player.current?.pause();
    setDraft(d);
    setTimeText(formatTime(d.sec));
    requestAnimationFrame(() => textRef.current?.focus());
  }, []);

  function memoHere() {
    const t = player.current?.current();
    open({ id: null, sec: Math.max(0, Math.floor(t ?? 0)), text: "" });
  }

  /** 今の再生位置の脚注を、本文のカーソル位置に入れる (再生は止めない) */
  function footnoteHere() {
    const t = player.current?.current();
    if (t == null || !info || !insert) return;
    const sec = Math.max(0, Math.floor(t));
    insert.insertScene(
      {
        key: `w:${info.assetId}:${sec}`,
        assetId: info.assetId,
        label: info.title,
        url: info.youtubeId ? `https://www.youtube.com/watch?v=${info.youtubeId}` : undefined,
      },
      (no) => footnoteMark(no, sec),
      (no) => {
        const text = `本文に ${footnoteMark(no, sec)} を入れました`;
        setPut(text);
        studio?.notify(text);
      },
      { stay: true }
    );
  }

  function shift(d: number) {
    if (!draft) return;
    const sec = Math.max(0, draft.sec + d);
    setDraft({ ...draft, sec });
    setTimeText(formatTime(sec));
  }

  async function save() {
    if (!draft || !info) return;
    const sec = parseTime(timeText.normalize("NFKC"));
    if (sec == null) {
      notes.setError("時刻は 12:34 や 1:02:03 の形で入れてください");
      return;
    }
    const old = draft.id ? mine.find((n) => n.id === draft.id) : null;
    const ok = old
      ? await notes.update(old, title, { sec, note: draft.text })
      : await notes.add({ assetId: info.assetId, title }, sec, draft.text);
    if (!ok) return;
    setDraft(null);
    if (!old) player.current?.play();
  }

  const draftLine = draft ? captionLineAt(rows, parseTime(timeText.normalize("NFKC")) ?? draft.sec) : "";

  return (
    <div className="@container space-y-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[0.72rem] text-slate-400">見返す{info?.date ? ` · ${info.date.slice(0, 10)}` : ""}</div>
          <h2 className="text-xs font-semibold text-slate-800 line-clamp-2 break-all">{title}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="見返すを閉じる" className="shrink-0 rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
          <X size={14} />
        </button>
      </div>

      {/* 広いとき (素材の欄を広げたとき) は 動画・メモ | 字幕 を横に並べ、左を上に留める。狭いときは動画だけを上に留める */}
      <div className="grid grid-cols-1 items-start gap-2 @[40rem]:grid-cols-[minmax(0,1fr)_minmax(260px,38%)] @[40rem]:gap-3">
        <div className="contents @[40rem]:sticky @[40rem]:top-0 @[40rem]:flex @[40rem]:max-h-[calc(100dvh-4rem-var(--site-header))] @[40rem]:flex-col @[40rem]:gap-2">
          <div className="sticky top-0 z-10 space-y-1.5 bg-slate-50 pb-1 @[40rem]:static @[40rem]:pb-0">
            {!info && !error && (
              <div className="flex aspect-video items-center justify-center rounded-lg bg-slate-950 text-xs text-slate-300">
                <Loader2 size={16} className="animate-spin" />
              </div>
            )}
            {info?.youtubeId ? (
              <YouTubePlayer videoId={info.youtubeId} handleRef={player} />
            ) : info?.playbackUrl ? (
              <FilePlayer src={info.playbackUrl} handleRef={player} />
            ) : info?.driveFileId ? (
              <iframe
                src={`https://drive.google.com/file/d/${encodeURIComponent(info.driveFileId)}/preview`}
                title={info.title}
                allow="autoplay; fullscreen"
                className="aspect-video w-full rounded-lg bg-slate-950"
              />
            ) : null}
            {info && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {readsTime && (
                  <>
                    <span className="tabular-nums text-slate-600">{now != null ? formatTime(now) : "--:--"}</span>
                    <button
                      type="button"
                      onClick={() => player.current?.seek(Math.max(0, (now ?? 0) - 5))}
                      className="h-8 rounded-full border border-slate-300 bg-white px-2 text-[0.72rem] text-slate-600 hover:bg-slate-50"
                    >
                      5 秒戻す
                    </button>
                  </>
                )}
                {editable && insert && readsTime && (
                  <button
                    type="button"
                    onClick={footnoteHere}
                    disabled={!insert.canInsert || now == null}
                    title={insert.canInsert ? undefined : "本文のエディタが開くと押せます"}
                    className="inline-flex h-11 basis-full items-center justify-center gap-1.5 rounded-full bg-indigo-600 px-3 text-[13px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 @[40rem]:h-9 @[40rem]:basis-auto"
                  >
                    <Timer size={15} /> 今の時刻{now != null ? ` ${formatTime(now)} ` : ""}で脚注を入れる
                  </button>
                )}
                {editable && (
                  <button
                    type="button"
                    onClick={memoHere}
                    disabled={!!draft}
                    className="inline-flex h-8 items-center gap-1 rounded-full border border-indigo-300 bg-white px-2.5 text-[12px] font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                  >
                    <SquarePen size={13} /> ここでメモ（止めて書く）
                  </button>
                )}
                {!readsTime && <span className="text-[0.72rem] text-slate-500">この再生では位置を読めないので、メモの欄で時刻を入れます</span>}
                {put && (
                  <span role="status" className="basis-full text-[0.72rem] text-emerald-700">
                    {put}
                  </span>
                )}
                {insert?.error && <span className="basis-full text-[0.72rem] text-red-700">{insert.error}</span>}
              </div>
            )}
          </div>

          {draft && (
            <div className="rounded-lg border-2 border-indigo-400 bg-white p-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  value={timeText}
                  onChange={(e) => setTimeText(e.target.value)}
                  aria-label="メモの時刻"
                  inputMode="numeric"
                  className="h-7 w-20 rounded border border-indigo-200 bg-indigo-50 px-1.5 text-center font-semibold tabular-nums text-indigo-700"
                />
                <button type="button" onClick={() => shift(-5)} className="h-7 rounded-full border border-slate-300 px-2 text-[0.72rem] text-slate-600 hover:bg-slate-50">
                  −5 秒
                </button>
                <button type="button" onClick={() => shift(5)} className="h-7 rounded-full border border-slate-300 px-2 text-[0.72rem] text-slate-600 hover:bg-slate-50">
                  +5 秒
                </button>
                <span className="text-[0.72rem] text-slate-400">この時刻で残す</span>
              </div>
              {draftLine && <div className="mt-1.5 rounded bg-slate-100 px-1.5 py-1 text-[0.72rem] text-slate-600">字幕（参考）: {draftLine}</div>}
              <textarea
                ref={textRef}
                value={draft.text}
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
                }}
                rows={3}
                placeholder="自分の言葉でメモ（例: ぬいぐるみを持ってきた理由をここで話す）"
                className="mt-1.5 w-full rounded border border-slate-300 px-1.5 py-1 text-xs"
              />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={notes.busy}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-slate-900 px-2.5 text-[12px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {notes.busy && <Loader2 size={12} className="animate-spin" />}
                  {draft.id ? "メモを直す" : "メモを残して再生に戻る"}
                </button>
                {draftLine && (
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, text: `${draft.text}${draft.text ? " " : ""}「${draftLine}」` })}
                    className="h-8 rounded-full border border-slate-300 px-2 text-[0.72rem] text-slate-600 hover:bg-slate-50"
                  >
                    字幕の文をメモに写す
                  </button>
                )}
                <button type="button" onClick={() => setDraft(null)} className="h-8 rounded-full border border-slate-300 px-2 text-[0.72rem] text-slate-600 hover:bg-slate-50">
                  やめる
                </button>
              </div>
              <p className="mt-1 text-[0.72rem] text-slate-400">メモは企画に残ります（別の端末・後日でも、企画を見られる人に見えます）</p>
            </div>
          )}

          {(error || notes.error) && <p className="text-[0.72rem] text-red-700">{error ?? notes.error}</p>}

          {info && (
            <div className="order-2 space-y-1.5 @[40rem]:order-none @[40rem]:min-h-0 @[40rem]:flex-1 @[40rem]:overflow-y-auto">
              <div className="text-[0.72rem] font-medium text-slate-600">
                この動画のメモ {mine.length}
                {mine.length > 0 && <span className="ml-1 font-normal text-slate-400">（企画の「メモ」タブから本文に入れられます）</span>}
              </div>
              {notes.groups === null ? (
                <p className="text-[0.72rem] text-slate-400">メモを読み込み中…</p>
              ) : mine.length === 0 ? (
                <p className="rounded border border-dashed border-slate-300 bg-white px-2 py-3 text-center text-[0.72rem] text-slate-500">
                  まだメモはありません。気になった所で「ここでメモ（止めて書く）」
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {mine.map((n) => (
                    <WatchNoteCard
                      key={n.id}
                      note={n}
                      onSeek={readsTime ? () => player.current?.seek(n.sec) : undefined}
                      onEdit={editable ? () => open({ id: n.id, sec: n.sec, text: n.note }) : undefined}
                      onRemove={editable ? () => void notes.remove(n) : undefined}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="order-1 min-w-0 space-y-2 @[40rem]:order-none">
          {info && (
            <Captions
              captions={info.captions}
              now={readsTime ? now : null}
              onSeek={(sec) => player.current?.seek(sec)}
              canSeek={readsTime}
              onMark={editable ? (row) => open({ id: null, sec: Math.floor(row.s), text: "" }) : undefined}
              marked={(row) => mine.some((m) => m.sec === Math.floor(row.s))}
            />
          )}
          {info && !info.youtubeId && !info.playbackUrl && info.driveFileId && (
            <p className="text-[0.72rem] text-slate-500">
              作業台で再生できるコピーが無いので Drive で再生しています（Drive の権限が要ります）。
              <Link href={`/assets/${info.assetId}`} target="_blank" className="ml-1 inline-flex items-center gap-0.5 hover:underline">
                素材を開く <ExternalLink size={10} />
              </Link>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** メモ 1 件 (時刻から見る・メモ・その時刻の字幕)。`children` に本文へ入れるボタンなどを足す */
export function WatchNoteCard({
  note,
  onSeek,
  onEdit,
  onRemove,
  children,
}: {
  note: WatchNoteView;
  onSeek?: () => void;
  onEdit?: () => void;
  onRemove?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <li className="rounded-lg border border-slate-200 bg-white p-2 text-xs">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onSeek}
          disabled={!onSeek}
          className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-2 py-0.5 font-semibold tabular-nums text-indigo-700 hover:bg-indigo-100 disabled:opacity-60"
        >
          <Play size={10} fill="currentColor" /> {formatTime(note.sec)} から見る
        </button>
        {note.createdBy && <span className="truncate text-[0.72rem] text-slate-400">{note.createdBy}</span>}
        <span className="ml-auto flex items-center gap-0.5">
          {onEdit && (
            <button type="button" onClick={onEdit} aria-label={`${formatTime(note.sec)} のメモを直す`} className="rounded-full p-1 text-slate-400 hover:text-slate-700">
              <Pencil size={12} />
            </button>
          )}
          {onRemove && (
            <button type="button" onClick={onRemove} aria-label={`${formatTime(note.sec)} のメモを消す`} className="rounded-full p-1 text-slate-400 hover:text-rose-600">
              <Trash2 size={12} />
            </button>
          )}
        </span>
      </div>
      <p className="mt-1 whitespace-pre-wrap text-slate-800">{note.note.trim() || <span className="text-slate-400">（メモなし）</span>}</p>
      {note.line && <p className="mt-1 rounded bg-slate-100 px-1.5 py-1 text-[0.72rem] text-slate-600">字幕: {note.line}</p>}
      {children}
    </li>
  );
}

const CAPTION_SOURCE_LABEL = { youtube: "YouTube の字幕", youtube_auto: "YouTube の自動字幕", whisper: "文字起こし" } as const;
/** 一度に並べる行の上限 (長い配信で数千行になる) */
const CAPTION_ROWS = 3000;

/** 字幕の行。言葉で探して、行の時刻へ飛ぶ・その行の時刻でメモを書く */
function Captions({
  captions,
  now,
  canSeek,
  onSeek,
  onMark,
  marked,
}: {
  captions: Ok["captions"];
  now: number | null;
  canSeek: boolean;
  onSeek: (sec: number) => void;
  /** その行の時刻でメモを書く (書けないときは無し) */
  onMark?: (row: CaptionSegment) => void;
  /** その時刻のメモがある */
  marked: (row: CaptionSegment) => boolean;
}) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const rows = useMemo(() => captions?.segments ?? [], [captions]);
  const hits = useMemo(() => searchSegments(rows, query), [rows, query]);
  const current = now != null ? segmentAt(rows, now) : -1;
  const shown = hits.slice(0, CAPTION_ROWS);

  // 流れている行を見えるところへ (行を勝手に動かさず、押したときだけ)
  function toCurrent() {
    setQuery("");
    requestAnimationFrame(() => {
      const el = list.current?.querySelector<HTMLElement>(`[data-row="${current}"]`);
      if (el && list.current) list.current.scrollTop = el.offsetTop - 40;
    });
  }

  if (!captions || rows.length === 0) {
    return <p className="text-[0.72rem] text-slate-400">字幕はまだありません（言葉で場面を探すには字幕が要ります）</p>;
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 text-[0.72rem] font-medium text-slate-600">字幕</span>
        <span className="shrink-0 text-[0.72rem] text-slate-400">{CAPTION_SOURCE_LABEL[captions.source]}</span>
        <label className="ml-auto flex min-w-0 flex-1 items-center gap-1 rounded border border-slate-300 bg-white px-1.5">
          <Search size={11} className="shrink-0 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="言っていた言葉で探す"
            aria-label="字幕を探す"
            className="h-7 min-w-0 flex-1 bg-transparent text-[0.72rem] outline-none"
          />
        </label>
      </div>
      <div className="flex items-center gap-2 text-[0.72rem] text-slate-400">
        <span>
          {query.trim() ? `${hits.length} 行` : `${rows.length} 行`}
          {hits.length > CAPTION_ROWS ? `（先頭の ${CAPTION_ROWS} 行）` : ""}
        </span>
        {current >= 0 && (
          <button type="button" onClick={toCurrent} className="ml-auto rounded-full px-2 text-indigo-600 hover:bg-indigo-50">
            今の行へ（{formatTime(rows[current].s)}）
          </button>
        )}
      </div>
      <ul ref={list} className="relative max-h-[40vh] overflow-y-auto @[40rem]:max-h-[calc(100dvh-16rem-var(--site-header))] rounded-lg border border-slate-200 bg-white text-xs">
        {shown.map((i) => {
          const row = rows[i];
          const on = i === current;
          return (
            <li key={i} data-row={i} className={`flex items-start gap-1.5 border-b border-slate-100 px-1.5 py-1 last:border-0 ${on ? "bg-amber-50" : ""}`}>
              <button
                type="button"
                onClick={() => onSeek(row.s)}
                disabled={!canSeek}
                title="ここから再生"
                className="shrink-0 rounded-full px-2 py-0.5 font-semibold tabular-nums text-indigo-700 hover:bg-indigo-50 disabled:text-slate-500"
              >
                {formatTime(row.s)}
              </button>
              <span className="min-w-0 flex-1 py-0.5 leading-snug text-slate-700">{row.t}</span>
              {marked(row) && <span className="shrink-0 py-0.5 text-[0.72rem] text-emerald-600">メモあり</span>}
              {onMark && (
                <button
                  type="button"
                  onClick={() => onMark(row)}
                  aria-label={`${formatTime(row.s)} の行でメモを書く`}
                  className="shrink-0 rounded-full border border-slate-300 px-2 py-0.5 text-[0.72rem] text-slate-600 hover:bg-slate-50"
                >
                  ここでメモ
                </button>
              )}
            </li>
          );
        })}
        {shown.length === 0 && <li className="px-2 py-3 text-center text-[0.72rem] text-slate-400">見つかりません</li>}
      </ul>
      {captions.source !== "youtube" && <p className="text-[0.72rem] text-slate-400">自動の字幕は聞き違いがあります。引用にするときは再生して確かめてください</p>}
    </div>
  );
}

/** <video> (再生用コピー。非公開 R2 の署名付き URL をブラウザが直接読む) */
function FilePlayer({ src, handleRef }: { src: string; handleRef: React.MutableRefObject<PlayerHandle | null> }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    handleRef.current = {
      current: () => ref.current?.currentTime ?? null,
      seek: (sec) => {
        if (!ref.current) return;
        ref.current.currentTime = sec;
        void ref.current.play().catch(() => {});
      },
      pause: () => ref.current?.pause(),
      play: () => void ref.current?.play().catch(() => {}),
      ready: () => (ref.current?.readyState ?? 0) >= 1,
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);
  return <video ref={ref} src={src} controls playsInline preload="metadata" className="aspect-video w-full rounded-lg bg-black" />;
}

interface YTPlayer {
  getCurrentTime(): number;
  seekTo(sec: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  destroy(): void;
}
interface YTNamespace {
  Player: new (el: HTMLElement, opts: Record<string, unknown>) => YTPlayer;
}

let ytReady: Promise<YTNamespace> | null = null;
/** YouTube の IFrame API を 1 回だけ読む */
function loadYouTube(): Promise<YTNamespace> {
  const w = window as unknown as { YT?: YTNamespace & { Player?: unknown }; onYouTubeIframeAPIReady?: () => void };
  if (w.YT?.Player) return Promise.resolve(w.YT);
  if (ytReady) return ytReady;
  ytReady = new Promise((resolve) => {
    const prev = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve(w.YT!);
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    document.head.appendChild(s);
  });
  return ytReady;
}

/** YouTube の埋め込み (IFrame API で再生位置を読む・飛ぶ) */
function YouTubePlayer({ videoId, handleRef }: { videoId: string; handleRef: React.MutableRefObject<PlayerHandle | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const yt = useRef<YTPlayer | null>(null);
  const ready = useRef(false);

  const attach = useCallback(() => {
    handleRef.current = {
      current: () => (ready.current && yt.current ? yt.current.getCurrentTime() : null),
      seek: (sec) => {
        if (!ready.current || !yt.current) return;
        yt.current.seekTo(sec, true);
        yt.current.playVideo();
      },
      pause: () => {
        if (ready.current) yt.current?.pauseVideo();
      },
      play: () => {
        if (ready.current) yt.current?.playVideo();
      },
      ready: () => ready.current,
    };
  }, [handleRef]);

  useEffect(() => {
    let cancelled = false;
    const mount = document.createElement("div");
    box.current?.appendChild(mount);
    loadYouTube().then((YT) => {
      if (cancelled) return;
      yt.current = new YT.Player(mount, {
        videoId,
        host: "https://www.youtube-nocookie.com",
        width: "100%",
        height: "100%",
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
        events: { onReady: () => (ready.current = true) },
      });
      attach();
    });
    return () => {
      cancelled = true;
      ready.current = false;
      yt.current?.destroy();
      yt.current = null;
      handleRef.current = null;
      mount.remove();
    };
  }, [videoId, attach, handleRef]);

  return <div ref={box} className="relative aspect-video w-full overflow-hidden rounded-lg bg-black [&_iframe]:absolute [&_iframe]:inset-0 [&_iframe]:!h-full [&_iframe]:!w-full" />;
}
