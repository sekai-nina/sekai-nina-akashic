"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { Maximize, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { Lightbox } from "@/components/lightbox";
import { LEAD_IN_SEC, PRE_ROLL_SEC, type LiveSongClipView } from "@/lib/live/song-clips";
import { MERGE_SHOWS, clock, countText, isPlayable, nextTake, pickTake, rowOfTake, showName, watchGroups, watchHref, watchRows, type WatchLive, type WatchRow, type WatchTake, type WornSong } from "@/lib/live/watch";
import { normalizeSongTitle } from "@/lib/songs/normalize";
import { cn, formatJpDateRange } from "@/lib/utils";
import { requestPlay, takePlayRequest } from "../../play-request";
import css from "./live-watch.module.css";
import { RangeEditor } from "./range-editor";
import { SaveVideo } from "./save-video";
import { SeekBar } from "./seek-bar";

/** 同じ曲を披露した、ほかのライブの動画 */
export interface Elsewhere {
  name: string;
  show: string;
  href: string;
}

interface Props {
  live: WatchLive;
  worn: WornSong[];
  clips: LiveSongClipView[];
  /** 曲名 (`normalizeSongTitle`) ごと */
  elsewhere: Record<string, Elsewhere[]>;
  canEdit: boolean;
}

/**
 * 1 本のライブのセトリと、曲ごとの動画。動画の要素は 1 つだけで、曲を替えるときは中身 (src) を替える。
 * 開いただけでは読み込まず、押したその場で `play()` を呼ぶ (iPhone は、押した直後でないと音つきで再生できない)
 */
export function LiveWatch({ live, worn, clips, elsewhere, canEdit }: Props) {
  const { performances, outfits } = live;
  const router = useRouter();
  const merged = performances.length <= MERGE_SHOWS;
  const [day, setDay] = useState(() => Math.max(0, performances.findIndex((p) => clips.some((c) => c.date === p.date && (!p.label || !c.label || c.label === p.label)))));
  const shows = useMemo(() => (merged ? performances.map((_, i) => i) : [day]), [merged, performances, day]);
  const rows = useMemo(() => watchRows(performances, shows, worn, clips), [performances, shows, worn, clips]);
  const groups = useMemo(() => watchGroups(rows, outfits), [rows, outfits]);
  const [only, setOnly] = useState(false);
  const [big, setBig] = useState<{ src: string; alt: string } | null>(null);

  const video = useRef<HTMLVideoElement>(null);
  const list = useRef<HTMLElement>(null);
  const player = useRef<HTMLElement>(null);
  /** いま再生しているもの。動画の知らせ (timeupdate など) は描き直しより先に来るので、state とは別に持つ */
  const now = useRef<WatchTake | null>(null);
  /** 動画の長さが分かったら移る所 (ファイルの頭からの秒) */
  const want = useRef(0);
  const [cur, setCur] = useState<{ show: number; no: number; from: number; run: number } | null>(null);
  const [state, setState] = useState<"stopped" | "loading" | "playing" | "failed">("stopped");
  const [refreshing, refresh] = useTransition();
  const retry = useRef<number | null>(null);
  /** 初めて動画の欄を開いたときの、押した行の位置 */
  const pressed = useRef<{ key: string; top: number } | null>(null);

  /** 頭と終わりを直している間は、終わりを越えても次の曲へ進まない */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 保存できなかった知らせ。保存中に別の曲へ移っていても出す */
  const [saveError, setSaveError] = useState<{ id: string; title: string; text: string } | null>(null);
  /** 「聞く」で止める所。ほかの操作をしたら消す */
  const stopAt = useRef<number | null>(null);
  const playButton = useRef<HTMLButtonElement>(null);

  const at = rowOfTake(rows, cur);
  const row = at < 0 ? null : rows[at];
  const take = row?.takes.find((t) => t.show === cur!.show);
  const editing = !!take?.clip && take.clip.id === editingId;
  // 頭と終わりを保存すると、同じ曲の時刻だけが替わる
  useEffect(() => {
    if (take) now.current = take;
  }, [take]);
  const pick = (r: WatchRow) => pickTake(r, day);
  const anyVideo = rows.some((r) => pick(r));

  function play() {
    setState("loading");
    video.current!.play().catch((e: unknown) => {
      // 押していないときの再生はブラウザが断る。止まった形にして、▶ を押してもらう。曲を替えて打ち切られた分は無視する
      const name = e instanceof DOMException ? e.name : "";
      if (name !== "AbortError") setState(name === "NotAllowedError" ? "stopped" : "failed");
    });
  }

  function start(t: WatchTake, opts: { from?: number; paused?: boolean; editing?: boolean } = {}) {
    if (!isPlayable(t)) return;
    const v = video.current!;
    const from = opts.from ?? Math.max(0, t.clip.headSec - PRE_ROLL_SEC);
    now.current = t;
    want.current = from;
    // 始める所は onLoadedMetadata で決める。URL に #t= を付けると、読み込み中に位置を動かしたときに Safari が元へ戻す
    v.src = t.clip.url;
    setCur((c) => ({ show: t.show, no: t.no, from, run: (c?.run ?? 0) + 1 }));
    retry.current = null;
    stopAt.current = null;
    if (!opts.editing) setEditingId(null);
    // 2 日を 1 本にしたときは日を替えない。片方の日だけの曲を通っても、選んだ日へ戻る
    if (!merged) setDay(t.show);
    const p = performances[t.show];
    window.history.replaceState(null, "", watchHref(live.id, { date: p.date, label: p.label, no: t.no }));
    if (opts.paused) setState("stopped");
    else play();
  }

  function press(r: WatchRow) {
    if (row && r.key === row.key) return toggle();
    const t = pick(r);
    if (!t) return;
    if (!cur) pressed.current = { key: r.key, top: rowTop(r.key) };
    start(t);
  }

  function toggle() {
    const v = video.current!;
    stopAt.current = null;
    if (state === "failed") reload();
    else if (!v.paused) v.pause();
    else {
      // 最後の曲が終わったあとは、曲の頭から
      if (take?.clip && !editing && (v.ended || v.currentTime >= take.clip.endSec)) seek(Math.max(0, take.clip.headSec - PRE_ROLL_SEC));
      play();
    }
  }

  function finish() {
    if (editing) return;
    // 描き直しの前に来ることがあるので、いま再生しているものから数える
    const next = nextTake(rows, rowOfTake(rows, now.current), 1, day, only);
    if (next) start(next);
    else video.current!.pause();
  }

  function seek(sec: number) {
    want.current = sec;
    stopAt.current = null;
    const v = video.current!;
    if (v.readyState >= 1) v.currentTime = sec;
  }

  /** いまの所。まだ読み込んでいなければ、始める予定の所 */
  const position = () => (video.current!.readyState >= 1 ? video.current!.currentTime : want.current);

  function listen(from: number, to: number) {
    if (state === "failed") return reload();
    seek(from);
    stopAt.current = to;
    play();
  }

  /** 直す欄を閉じる。保存したなら、画面の描き直しを待たずに新しい終わりで動く */
  function closeEditor(id: string, saved?: { headSec: number; endSec: number }) {
    setEditingId((e) => (e === id ? null : e));
    const t = now.current;
    if (t?.clip?.id !== id) return;
    if (saved) now.current = { ...t, clip: { ...t.clip, ...saved } };
    stopAt.current = null;
    // 終わりより先を流していたら、次の曲へ飛ばずに止まる
    if (video.current!.currentTime >= (saved ?? t.clip).endSec) video.current!.pause();
    playButton.current?.focus({ preventScroll: true });
  }

  /** 期限の切れた URL を取り直して、止まった所から */
  function reload() {
    retry.current = video.current!.currentTime || want.current;
    refresh(() => router.refresh());
  }
  useEffect(() => {
    if (refreshing || retry.current === null) return;
    const from = retry.current;
    retry.current = null;
    if (take) start(take, { from, editing });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshing]);

  function fullscreen() {
    const v = video.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (v.requestFullscreen) return void v.requestFullscreen().catch(() => {});
    // iPhone は、動画を読み込むまで全画面にできない。先に再生を始め、次に押したときに開く
    if (v.readyState >= 1) v.webkitEnterFullscreen?.();
    else if (v.paused) toggle();
  }
  useEffect(() => {
    // 全画面の間だけ、ブラウザの操作の帯を出す (曲名の行とボタンが隠れるため)
    const on = () => void (video.current && (video.current.controls = document.fullscreenElement === video.current));
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const rowOf = (key: string) => list.current?.querySelector<HTMLElement>(`[data-row="${key}"]`);
  const rowTop = (key: string) => rowOf(key)?.getBoundingClientRect().top ?? 0;
  // 動画の欄が開いて一覧がずれても、押した行を同じ所に (欄に隠れるなら、そのすぐ下に) 置く
  useLayoutEffect(() => {
    const p = pressed.current;
    pressed.current = null;
    const scroller = list.current?.closest("main");
    if (!p || !scroller) return;
    const box = player.current!.getBoundingClientRect();
    const stacked = getComputedStyle(player.current!).order !== "2";
    const top = Math.max(p.top, stacked ? scroller.getBoundingClientRect().top + box.height + 48 : 0);
    scroller.scrollTop += rowTop(p.key) - top;
  }, [cur]);

  // 検索の結果・控えた URL から来たとき。一覧で ▶ を押して来たのでなければ、押すまで読み込まない
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const q = new URLSearchParams(window.location.hash.slice(1));
    const show = performances.findIndex((p) => p.date === q.get("d") && p.label === (q.get("l") ?? ""));
    const asked = takePlayRequest();
    if (show < 0) return;
    const target = (merged ? rows : watchRows(performances, [show], worn, clips)).find((r) => r.takes.some((t) => t.show === show && t.no === Number(q.get("n"))));
    if (!target) return;
    setDay(show);
    start(target.takes.find((t) => t.show === show)!, { paused: !asked });
    requestAnimationFrame(() => rowOf(target.key)?.scrollIntoView({ block: "center" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeDay(i: number) {
    now.current = null;
    video.current!.pause();
    video.current!.removeAttribute("src");
    video.current!.load();
    setCur(null);
    setState("stopped");
    setDay(i);
    window.history.replaceState(null, "", watchHref(live.id));
  }

  const others = row ? (elsewhere[normalizeSongTitle(row.title)] ?? []) : [];
  const otherList = others.length > 0 && row && (
    <>
      <span className="label !mb-0">ほかのライブの「{row.title}」</span>
      <ul>
        {others.map((o) => (
          <li key={o.href}>
            <Link href={o.href} prefetch={false} onClick={requestPlay} className="flex min-h-11 items-center justify-between gap-4 border-b border-slate-200 text-sm hover:text-teal-600">
              <span className="min-w-0">{o.name}</span>
              <span className="meta shrink-0">{o.show}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
  const first = performances[0];
  const venues = [...new Set(shows.map((i) => performances[i].venue).filter(Boolean))].join("、");
  const sameSongs = row?.takes.filter(isPlayable) ?? [];

  return (
    <div className={cn(css.root, row && css.has)}>
      <div className="page-header">
        {first && (
          <p className="kicker">
            <span>{formatJpDateRange(first.date, performances[performances.length - 1].date)}</span>
            {venues && <span>{venues}</span>}
          </p>
        )}
        <h1>{live.name}</h1>
        {!merged && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {performances.map((_, i) => (
              <button key={i} type="button" className="chip" aria-pressed={i === day} onClick={() => i !== day && changeDay(i)}>
                {showName(performances, i)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className={css.cols}>
        <section ref={player} className={cn(css.player, editing && css.editing)} hidden={!row} aria-label="再生">
          <div className={css.screen}>
            <video
              ref={video}
              playsInline
              aria-label={row?.title}
              preload="none"
              onClick={(e) => !e.currentTarget.controls && toggle()}
              onLoadedMetadata={(e) => {
                if (Math.abs(e.currentTarget.currentTime - want.current) > 0.3) e.currentTarget.currentTime = want.current;
              }}
              onPlay={() => setState("loading")}
              onPlaying={() => setState("playing")}
              onWaiting={() => setState((s) => (s === "playing" ? "loading" : s))}
              onPause={() => setState((s) => (s === "failed" ? s : "stopped"))}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                if (v.paused || v.seeking) return;
                // Safari は、頭へ移ったあとに playing を知らせないことがある
                if (v.readyState >= 3) setState("playing");
                if (stopAt.current !== null && v.currentTime >= stopAt.current) {
                  stopAt.current = null;
                  return v.pause();
                }
                const end = now.current?.clip?.endSec;
                if (end !== undefined && v.currentTime >= end) finish();
              }}
              onEnded={(e) => e.currentTarget.ended && finish()}
              onError={(e) => e.currentTarget.hasAttribute("src") && setState("failed")}
            />
            {state === "failed" ? (
              <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-white">
                <p>動画を読み込めませんでした。</p>
                <button type="button" className="btn-secondary" onClick={reload} disabled={refreshing}>
                  {refreshing ? "読み込んでいます…" : "読み込み直す"}
                </button>
              </div>
            ) : (
              state !== "playing" && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-white">
                  {state === "loading" ? <span className="rounded-full bg-black/50 px-4 py-1.5 text-sm">読み込み中…</span> : <Play size={56} fill="currentColor" className="opacity-90 drop-shadow" aria-hidden />}
                </div>
              )
            )}
          </div>
          {row && take && isPlayable(take) && (
            <>
              <SeekBar key={cur!.run} video={video} from={cur!.from} head={take.clip.headSec} end={take.clip.endSec} wide={editing ? { until: take.clip.durationSec } : undefined} onSeek={seek} />
              <div className="flex items-center gap-2">
                <p className="line-clamp-2 min-w-0 flex-1 font-bold leading-snug">{row.title}</p>
                <Step label="前の曲" to={nextTake(rows, at, -1, day, only)} onGo={start}>
                  <SkipBack size={20} fill="currentColor" />
                </Step>
                <button ref={playButton} type="button" className={css.ctl} onClick={toggle} aria-label={state === "stopped" || state === "failed" ? "再生" : "一時停止"}>
                  {state === "stopped" || state === "failed" ? <Play size={22} fill="currentColor" /> : <Pause size={22} fill="currentColor" />}
                </button>
                <Step label="次の曲" to={nextTake(rows, at, 1, day, only)} onGo={start}>
                  <SkipForward size={20} fill="currentColor" />
                </Step>
                <button type="button" className={css.ctl} onClick={fullscreen} aria-label="全画面で見る">
                  <Maximize size={18} />
                </button>
              </div>
              {saveError && saveError.id !== editingId && (
                <p className="text-sm text-red-700" role="alert">
                  「{saveError.title}」の頭と終わりは保存できていません。{saveError.text}
                </p>
              )}
              {take.clip.needsCheck && !editing && (
                <p className="flex flex-wrap items-center gap-x-3 text-sm">
                  <span className="text-amber-700">要確認: 曲の頭か終わりがずれているかもしれません</span>
                  <button type="button" className="section-link" onClick={() => setEditingId(take.clip.id)}>
                    聞いて直す
                  </button>
                </p>
              )}
              {editing ? (
                <RangeEditor
                  key={take.clip.id}
                  clip={take.clip}
                  position={position}
                  error={saveError?.id === take.clip.id ? saveError.text : ""}
                  onError={(text) => setSaveError(text ? { id: take.clip.id, title: row.title, text } : null)}
                  onListen={listen}
                  onClose={closeEditor}
                />
              ) : (
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {sameSongs.length > 1 ? (
                  sameSongs.map((t) => (
                    <button
                      key={t.show}
                      type="button"
                      className="chip"
                      aria-pressed={t.show === take.show}
                      onClick={() => {
                        if (t.show === take.show || !isPlayable(t)) return;
                        setDay(t.show);
                        // 同じ曲の同じ所から
                        const into = (video.current!.currentTime || want.current) - take.clip.headSec;
                        start(t, { from: Math.min(Math.max(0, t.clip.headSec + into), t.clip.endSec - 1) });
                      }}
                    >
                      {showName(performances, t.show)}
                    </button>
                  ))
                ) : (
                  <span className="meta">{showName(performances, take.show)}</span>
                )}
                {take.clip.headSec >= LEAD_IN_SEC && (
                  <button type="button" className="chip" onClick={() => start(take, { from: 0 })}>
                    曲の前から
                  </button>
                )}
                <SaveVideo key={take.clip.id} clip={take.clip} />
                {take.clip.videoAssetId && (
                  <button
                    type="button"
                    className="section-link ml-auto"
                    onClick={() => router.push(`/video-scenes/${take.clip.videoAssetId}?t=${Math.floor(take.clip.startSec + (video.current!.currentTime || want.current))}`)}
                  >
                    この場面を使う
                  </button>
                )}
              </div>
              )}
            </>
          )}
          {otherList && <div className={cn(css.pc, "mt-4 border-t border-slate-200 pt-3")}>{otherList}</div>}
        </section>

        <section ref={list} className={css.list}>
          <div className="section-head section-head--rule !mb-0">
            <h2>セットリスト</h2>
          </div>
          {rows.length === 0 ? (
            <p className="meta py-6">曲順はまだ入っていません。</p>
          ) : (
            <>
              <p className="mt-3 text-sm">
                <span className={css.dot} aria-hidden>●</span> 坂井新奈が出た曲　{countText(performances, shows)}
              </p>
              {anyVideo ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const t = nextTake(rows, -1, 1, day, only);
                      if (!t) return;
                      if (!cur) pressed.current = { key: rows.find((r) => r.takes.includes(t))!.key, top: 0 };
                      start(t);
                    }}
                  >
                    <Play size={12} fill="currentColor" aria-hidden /> 続けて見る
                  </button>
                  {rows.some((r) => r.takes.some((t) => !t.participated)) && (
                    <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm font-semibold">
                      <input type="checkbox" className="h-5 w-5 accent-teal-600" checked={only} onChange={(e) => setOnly(e.target.checked)} />
                      坂井新奈が出た曲だけ
                    </label>
                  )}
                </div>
              ) : (
                canEdit && <p className="meta mt-1">{merged ? "このライブの動画はありません。" : "この公演の動画はありません。"}</p>
              )}
              {groups.some((g) => g.outfits.some((o) => o.outfit.imageUrl)) && <p className="meta mt-2">※ 衣装をもとにした、本人の顔を描かないAI生成イラストです。</p>}
              {groups.map((g) => {
                const pictures = g.outfits.filter((o) => o.outfit.imageUrl);
                const splitDays = g.outfits.length > 1;
                const names = g.outfits.map(({ outfit, shows: on }) => `${outfit.name || `衣装 ${outfit.no}`}${splitDays && merged ? `（${on.map((i) => showName(performances, i)).join("・")}）` : ""}`).join("、");
                const label = g.section || g.outfits.map((o) => `衣装 ${o.outfit.no}`).join("・");
                return (
                  <div key={g.key} className={cn(css.block, pictures.length > 0 && css.pic)}>
                    {pictures.length > 0 && (
                      <div className="space-y-2">
                        {pictures.map(({ outfit }) => (
                          <button key={outfit.id} type="button" className="block w-full cursor-zoom-in rounded-lg" aria-label={`衣装 ${outfit.no}の絵を大きく見る`} onClick={() => setBig({ src: outfit.imageUrl!, alt: outfit.name || `衣装 ${outfit.no}` })}>
                            <img src={outfit.imageUrl!} alt="" loading="lazy" decoding="async" />
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="min-w-0">
                      {label && (
                        <h3 className="mb-1.5 text-lg font-bold leading-snug">
                          <span className="label !mb-0">{label}</span>
                          {names !== label && names}
                        </h3>
                      )}
                      <ol>
                        {g.rows.map((i) => (
                          <li key={rows[i].key}>
                            <SongRow row={rows[i]} take={pick(rows[i])} current={i === at} onPress={() => press(rows[i])} note={rowNote(rows[i], shows.filter((s) => performances[s].setlist.length > 0).length > 1, (s) => showName(performances, s))} missing={canEdit && anyVideo} />
                          </li>
                        ))}
                      </ol>
                    </div>
                  </div>
                );
              })}
            </>
          )}
          {otherList && <div className={cn(css.sp, "mt-4")}>{otherList}</div>}
          {take?.clip && !take.clip.needsCheck && !editing && (
            <p className="mt-4">
              <button type="button" className="section-link !whitespace-normal text-left" onClick={() => setEditingId(take.clip!.id)}>
                「{row!.title}」の頭と終わりを直す
              </button>
            </p>
          )}
          {canEdit && (
            <p className="mt-4">
              <Link href={`/lives/${live.id}`} prefetch={false} className="section-link">
                記事の準備画面を開く
              </Link>
            </p>
          )}
        </section>
      </div>
      <Lightbox src={big?.src ?? null} alt={big?.alt ?? ""} onClose={() => setBig(null)} />
    </div>
  );
}

function Step({ label, to, onGo, children }: { label: string; to: WatchTake | undefined; onGo: (t: WatchTake) => void; children: React.ReactNode }) {
  return (
    <button type="button" className={css.ctl} aria-label={label} disabled={!to} onClick={() => to && onGo(to)}>
      {children}
    </button>
  );
}

/** 2 日で違う所の注記 */
function rowNote(row: WatchRow, two: boolean, name: (show: number) => string): string {
  if (!two) return "";
  if (row.takes.length === 1) return `${name(row.takes[0].show)}のみ`;
  const own = row.takes.filter((t) => t.participated);
  return own.length === 1 ? `坂井新奈は${name(own[0].show)}のみ` : "";
}

function SongRow({ row, take, current, note, missing, onPress }: { row: WatchRow; take: WatchTake | undefined; current: boolean; note: string; missing: boolean; onPress: () => void }) {
  const own = row.takes.some((t) => t.participated);
  const inner = (
    <>
      <span className={css.no}>{row.takes[0].no}</span>
      <span className={css.dot}>
        {own && (
          <>
            <span aria-hidden>●</span>
            <span className="sr-only">坂井新奈が出た曲</span>
          </>
        )}
      </span>
      <span className={css.title}>
        {row.title}
        {row.takes.some((t) => t.center) && <span className="ml-1.5 whitespace-nowrap text-xs font-bold text-teal-600">センター</span>}
      </span>
      <span className={css.when}>{note}</span>
    </>
  );
  const cls = cn(css.row, !own && css.out);
  if (!isPlayable(take))
    return (
      <div data-row={row.key} className={cls}>
        {inner}
        <span className={cn(css.len, "!text-slate-500")}>{missing && "動画なし"}</span>
      </div>
    );
  return (
    <button type="button" data-row={row.key} className={cls} aria-current={current ? "true" : undefined} onClick={onPress}>
      {inner}
      <span className={css.len}>
        <Play size={11} fill="currentColor" aria-hidden />
        {clock(take.clip.endSec - take.clip.headSec)}
      </span>
    </button>
  );
}
