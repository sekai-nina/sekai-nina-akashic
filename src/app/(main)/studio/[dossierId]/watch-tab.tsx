"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, Loader2, Plus, Quote, RotateCcw, Search, Timer, Trash2, X } from "lucide-react";
import { searchSegments, segmentAt, type CaptionSegment } from "@/lib/video/captions";
import { formatTime, markExcerpt, parseTime, youtubeTimeUrl } from "@/lib/video/watch";
import { studioWatchAction, type StudioWatch } from "./actions";
import type { StudioInsert } from "./materials-pane";

/** 見返す動画 (素材・検索の「▶ 見返す」から渡る) */
export interface WatchTarget {
  assetId: string;
  title: string;
}

interface Mark {
  id: string;
  sec: number;
  /** 何と言っていたか (引用にするなら書く) */
  text: string;
}

type Ok = Extract<StudioWatch, { ok: true }>;

/** 再生の操作口 (YouTube の埋め込みと <video> を同じ形で扱う) */
interface PlayerHandle {
  current(): number | null;
  seek(sec: number): void;
}

/**
 * 作業台の「見返す」タブ (トップダウンの記事作り: 覚えている動画を探して見返し、その場面を出典にする)。
 * 1. 素材・検索の「▶ 見返す」でここに来る。YouTube は埋め込み、Drive の動画は再生用コピーで、作業台を出ずに再生する
 * 2. 言っていた場面で「今の時刻に印」。何と言っていたかを書いておける (印はこの端末に残る)
 * 3. 印から「^[n] を入れる」「引用で入れる」。出典は時刻ごとに分かれ、YouTube なら `&t=754s` の URL が付く
 * 4. 字幕 (YouTube の字幕・文字起こし) があれば、言葉で場面を探して飛べる。行の「印」で、その時刻と文が印になる
 *
 * コピーが無く Drive の埋め込みで再生するときは、再生位置を読めないので時刻を手で入れる
 */
export function WatchTab({
  dossierId,
  target,
  articleId,
  editable,
  insert,
  onClose,
  load = studioWatchAction,
}: {
  dossierId: string;
  target: WatchTarget;
  articleId: string | null;
  editable: boolean;
  insert: StudioInsert;
  onClose: () => void;
  /** 差し替え口 (画面の確認用) */
  load?: typeof studioWatchAction;
}) {
  const [info, setInfo] = useState<Ok | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [manual, setManual] = useState("");
  const player = useRef<PlayerHandle | null>(null);
  const storageKey = `studio-watch:${dossierId}:${target.assetId}`;
  const [marks, setMarks] = useState<Mark[]>([]);

  useEffect(() => {
    let alive = true;
    setInfo(null);
    setError(null);
    load(target.assetId)
      .then((res) => {
        if (!alive) return;
        if (res.ok) setInfo(res);
        else setError(res.error);
      })
      .catch(() => alive && setError("読み込めませんでした"));
    try {
      const raw = localStorage.getItem(storageKey);
      setMarks(raw ? (JSON.parse(raw) as Mark[]) : []);
    } catch {
      setMarks([]);
    }
    return () => {
      alive = false;
    };
  }, [target.assetId, storageKey, load]);

  const saveMarks = (next: Mark[]) => {
    setMarks(next);
    try {
      if (next.length) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
    } catch {
      // 控えられないだけ
    }
  };

  // 再生位置を表示する (0.5 秒おき)
  useEffect(() => {
    const t = setInterval(() => setNow(player.current?.current() ?? null), 500);
    return () => clearInterval(t);
  }, []);

  function addMark(sec: number, text = "") {
    const s = Math.max(0, Math.floor(sec));
    const same = marks.find((m) => m.sec === s);
    if (same) {
      if (text && !same.text.trim()) saveMarks(marks.map((m) => (m.id === same.id ? { ...m, text } : m)));
      return;
    }
    saveMarks([...marks, { id: `${s}-${Date.now()}`, sec: s, text }].sort((a, b) => a.sec - b.sec));
  }

  function markNow() {
    const t = player.current?.current();
    if (t != null) addMark(t);
  }

  function markManual() {
    const t = parseTime(manual.normalize("NFKC"));
    if (t == null) {
      setError("時刻は 12:34 や 1:02:03 の形で入れてください");
      return;
    }
    setError(null);
    setManual("");
    addMark(t);
  }

  function put(mark: Mark, asQuote: boolean) {
    if (!info) return;
    const time = formatTime(mark.sec);
    const text = mark.text.trim();
    insert.insertExact(
      {
        key: `w:${mark.id}`,
        assetId: info.assetId,
        label: `${info.title}（${time}）`,
        excerpt: markExcerpt(mark.sec, text),
        url: info.youtubeId ? youtubeTimeUrl(info.youtubeId, mark.sec) : undefined,
      },
      (no) => (asQuote && text ? `\n> ${text}^[${no}]\n` : `^[${no}]`)
    );
  }

  const canPut = editable && !!articleId && insert.canInsert;
  const readsTime = !!info && (!!info.youtubeId || !!info.playbackUrl);

  return (
    <div className="@container space-y-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] text-slate-400">見返す{info?.date ? ` · ${info.date.slice(0, 10)}` : ""}</div>
          <h2 className="text-xs font-semibold text-slate-800 line-clamp-2 break-all">{info?.title ?? target.title}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="見返すを閉じる" className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
          <X size={14} />
        </button>
      </div>

      {/* 広いとき (素材の欄を広げたとき) は 動画 | 字幕・印 を横に並べ、動画を上に留める。狭いときは動画だけを上に留める */}
      <div className="grid grid-cols-1 items-start gap-2 @[40rem]:grid-cols-[minmax(0,1fr)_minmax(260px,38%)] @[40rem]:gap-3">
      <div className="contents @[40rem]:sticky @[40rem]:top-0 @[40rem]:flex @[40rem]:max-h-[calc(100dvh-4rem)] @[40rem]:flex-col @[40rem]:gap-2">
      <div className="sticky top-0 z-10 bg-slate-50 pb-1 @[40rem]:static @[40rem]:pb-0">
      {!info && !error && (
        <div className="flex aspect-video items-center justify-center rounded-lg bg-slate-900 text-xs text-slate-300">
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
          className="aspect-video w-full rounded-lg bg-slate-900"
        />
      ) : null}
      </div>

      {info && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {readsTime ? (
            <>
              <span className="tabular-nums text-slate-600">{now != null ? formatTime(now) : "--:--"}</span>
              <button type="button" onClick={() => player.current?.seek(Math.max(0, (now ?? 0) - 5))} className="h-7 rounded border border-slate-300 px-1.5 text-[11px] text-slate-600 hover:bg-slate-50">
                -5 秒
              </button>
              <button
                type="button"
                onClick={markNow}
                className="inline-flex h-7 items-center gap-1 rounded bg-indigo-600 px-2 text-[11px] text-white hover:bg-indigo-700"
              >
                <Timer size={12} /> 今の時刻に印
              </button>
            </>
          ) : (
            <span className="text-[11px] text-slate-500">この再生では位置を読めないので、時刻を入れて印を付けます</span>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              markManual();
            }}
            className="ml-auto flex items-center gap-1"
          >
            <input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="12:34"
              aria-label="時刻を入れて印"
              inputMode="numeric"
              className="h-7 w-16 rounded border border-slate-300 px-1.5 text-[11px]"
            />
            <button type="submit" disabled={!manual.trim()} className="h-7 rounded border border-slate-300 px-1.5 text-[11px] text-slate-600 hover:bg-slate-50 disabled:opacity-50">
              印
            </button>
          </form>
        </div>
      )}

      {error && <p className="text-[11px] text-red-700">{error}</p>}

      {info && (
        <div className="order-2 space-y-1.5 @[40rem]:order-none @[40rem]:min-h-0 @[40rem]:flex-1 @[40rem]:overflow-y-auto">
          <div className="text-[11px] font-medium text-slate-600">印 {marks.length}</div>
          {marks.length === 0 ? (
            <p className="rounded border border-dashed border-slate-300 bg-white px-2 py-3 text-center text-[11px] text-slate-500">
              言っていた場面で「今の時刻に印」。印から本文に出典（時刻つき）や引用を入れられます
            </p>
          ) : (
            <ul className="space-y-1.5">
              {marks.map((m) => (
                <li key={m.id} className="rounded-lg border border-slate-200 bg-white p-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => player.current?.seek(m.sec)}
                      disabled={!readsTime}
                      title="ここから再生"
                      className="inline-flex items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-0.5 font-semibold tabular-nums text-indigo-700 hover:bg-indigo-100 disabled:opacity-60"
                    >
                      <RotateCcw size={10} /> {formatTime(m.sec)}
                    </button>
                    <button
                      type="button"
                      onClick={() => saveMarks(marks.filter((x) => x.id !== m.id))}
                      aria-label={`${formatTime(m.sec)} の印を消す`}
                      className="ml-auto rounded p-1 text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <textarea
                    value={m.text}
                    onChange={(e) => saveMarks(marks.map((x) => (x.id === m.id ? { ...x, text: e.target.value } : x)))}
                    rows={2}
                    placeholder="何と言っていたか（引用にするなら書く）"
                    className="mt-1 w-full rounded border border-slate-200 px-1.5 py-1 text-xs"
                  />
                  {editable && (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={!canPut}
                        onClick={() => put(m, false)}
                        className="inline-flex items-center gap-0.5 rounded border border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {insert.pendingKey === `w:${m.id}` ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                        ^[n] を入れる
                      </button>
                      <button
                        type="button"
                        disabled={!canPut || !m.text.trim()}
                        onClick={() => put(m, true)}
                        className="inline-flex items-center gap-0.5 rounded bg-slate-900 px-1.5 py-0.5 text-[11px] text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Quote size={10} /> 引用で入れる
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {editable && !articleId && <p className="text-[11px] text-slate-500">記事を作ると、印から本文に入れられます（印はこの端末に残ります）</p>}
          {info.youtubeId && <p className="text-[11px] text-slate-400">出典は時刻ごとに分かれ、YouTube の時刻つきの URL が付きます</p>}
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
          onMark={(row) => addMark(row.s, row.t)}
          marked={(row) => marks.some((m) => m.sec === Math.floor(row.s))}
        />
      )}
      {info && !info.youtubeId && !info.playbackUrl && info.driveFileId && (
        <p className="text-[11px] text-slate-500">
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

const CAPTION_SOURCE_LABEL = { youtube: "YouTube の字幕", youtube_auto: "YouTube の自動字幕", whisper: "文字起こし" } as const;
/** 一度に並べる行の上限 (長い配信で数千行になる) */
const CAPTION_ROWS = 3000;

/** 字幕の行。言葉で探して、行の時刻へ飛ぶ・行を印にする */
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
  onMark: (row: CaptionSegment) => void;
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
    return <p className="text-[11px] text-slate-400">字幕はまだありません（言葉で場面を探すには字幕が要ります）</p>;
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 text-[11px] font-medium text-slate-600">字幕</span>
        <span className="shrink-0 text-[10px] text-slate-400">{CAPTION_SOURCE_LABEL[captions.source]}</span>
        <label className="ml-auto flex min-w-0 flex-1 items-center gap-1 rounded border border-slate-300 bg-white px-1.5">
          <Search size={11} className="shrink-0 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="言っていた言葉で探す"
            aria-label="字幕を探す"
            className="h-7 min-w-0 flex-1 bg-transparent text-[11px] outline-none"
          />
        </label>
      </div>
      <div className="flex items-center gap-2 text-[10px] text-slate-400">
        <span>
          {query.trim() ? `${hits.length} 行` : `${rows.length} 行`}
          {hits.length > CAPTION_ROWS ? `（先頭の ${CAPTION_ROWS} 行）` : ""}
        </span>
        {current >= 0 && (
          <button type="button" onClick={toCurrent} className="ml-auto rounded px-1 text-indigo-600 hover:bg-indigo-50">
            今の行へ（{formatTime(rows[current].s)}）
          </button>
        )}
      </div>
      <ul ref={list} className="relative max-h-[40vh] overflow-y-auto @[40rem]:max-h-[calc(100dvh-16rem)] rounded-lg border border-slate-200 bg-white text-xs">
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
                className="shrink-0 rounded px-1 py-0.5 font-semibold tabular-nums text-indigo-700 hover:bg-indigo-50 disabled:text-slate-500"
              >
                {formatTime(row.s)}
              </button>
              <span className="min-w-0 flex-1 py-0.5 leading-snug text-slate-700">{row.t}</span>
              <button
                type="button"
                onClick={() => onMark(row)}
                disabled={marked(row)}
                aria-label={`${formatTime(row.s)} の行を印にする`}
                className="shrink-0 rounded border border-slate-300 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50 disabled:border-transparent disabled:text-emerald-600"
              >
                {marked(row) ? "印済" : "印"}
              </button>
            </li>
          );
        })}
        {shown.length === 0 && <li className="px-2 py-3 text-center text-[11px] text-slate-400">見つかりません</li>}
      </ul>
      {captions.source !== "youtube" && <p className="text-[10px] text-slate-400">自動の字幕は聞き違いがあります。引用にするときは再生して確かめてください</p>}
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
