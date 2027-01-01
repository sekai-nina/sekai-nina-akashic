"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDriveWide } from "@/components/drive-frame";
import { PageBackLink } from "@/components/page-back-link";
import { replaceUrl } from "@/components/use-page-back";
import { useViewpoint } from "@/components/viewpoint/use-viewpoint";
import { ViewpointMark } from "@/components/viewpoint/viewpoint-mark";
import type { Viewpoint } from "@/lib/look-back/blogs";
import type { MarkFilter } from "@/lib/look-back/marks";
import { rangeText, type MediaClipView } from "@/lib/look-back/media-time";
import { write } from "@/lib/look-back/write";
import { cn, formatDateJa } from "@/lib/utils";
import { watchHref } from "@/lib/live/watch";
import { formatTime } from "@/lib/video/watch";
import { watchGroup, type WatchGroupKey } from "@/lib/watch/groups";
import { NO_VIDEO_MARK, resumeAt, rowMark, rowMarks, videoQuery, videoSequence, videoStateLabel, type VideoMark } from "@/lib/watch/marks";
import { driveHref, groupHref, versionsOf, videoHref, videoTitle, youtubeHref, type WatchVideo } from "@/lib/watch/video";
import { takePlayRequest } from "../../../lives/play-request";
import { usePhone } from "../../../look-back/clip-sheet";
import { ClipNowButton } from "../../../look-back/media/clip-now-button";
import { MediaClipList } from "../../../look-back/media/media-clip-list";
import { NextButton } from "../../../look-back/next-button";
import { SeenToggle } from "../../../look-back/media/seen-toggle";
import { PLAIN } from "../../../look-back/media/times";
import { useClipForm } from "../../../look-back/media/use-clip-form";
import { useKeepPlace } from "../../../look-back/media/use-keep-place";
import { useMediaClips } from "../../../look-back/media/use-media-clips";
import { useVideoReads } from "../../../look-back/media/use-video-reads";
import { useToast } from "../../../look-back/toast";
import { lastWatchedOf, rememberWatched } from "../../last-watched";
import { VideoRow } from "../../video-row";
import styles from "../../watch.module.css";
import { DrivePlayer } from "./drive-player";
import { FilePlayer } from "./file-player";
import type { PlayerHandle } from "./handle";
import { YouTubePlayer } from "./youtube-player";

/** スマホの下の一覧で、今の 1 本より上に出す数 */
const ABOVE = 2;
const NO_CLIPS: MediaClipView[] = [];
const NO_JUMP = { id: "", sec: 0, run: 0 };

/** 1 本の再生と、同じまとまりの一覧。別の回へは画面を移らずに切り替える (YouTube は続けて再生できる) */
export function Player({
  initialId,
  from,
  group: key,
  videos,
  lives,
  marks: savedMarks,
  clips: savedClips,
  filter,
  viewpoints,
  current,
  canClip,
  canEditViewpoints,
  thisYear,
}: {
  initialId: string;
  /** この時刻から始める (クリップから来たとき) */
  from: number | null;
  group: WatchGroupKey;
  videos: WatchVideo[];
  lives: Record<string, string>;
  marks: Record<string, VideoMark>;
  clips: Record<string, MediaClipView[]>;
  filter: MarkFilter;
  viewpoints: Viewpoint[];
  current: string | null;
  canClip: boolean;
  canEditViewpoints: boolean;
  thisYear: string;
}) {
  const group = watchGroup(key)!;
  // 並びは開いたときに決めて動かさない (見た印・クリップが付いても、前に戻れる)
  const [narrowed, setNarrowed] = useState(() => {
    const first = videos.find((v) => versionsOf(v).some((x) => x.id === initialId))?.id ?? initialId;
    const list = videoSequence(videos, rowMarks(videos, savedMarks), filter, first);
    return filter.state !== "all" && list !== videos ? { ids: new Set(list.map((v) => v.id)), via: videoQuery(filter) } : null;
  });
  const list = useMemo(() => (narrowed ? videos.filter((v) => narrowed.ids.has(v.id)) : videos), [videos, narrowed]);
  const via = narrowed?.via ?? "";

  // 今の 1 本は URL で決める。切り替えると URL も替わる
  const path = usePathname().split("/").pop();
  const id = list.some((v) => versionsOf(v).some((x) => x.id === path)) ? path : initialId;
  const index = Math.max(0, list.findIndex((v) => versionsOf(v).some((x) => x.id === id)));
  /** 一覧の 1 行。ミーグリの定点は、この中に「にぃたんの所だけ」と「全体」が入る */
  const row = list[index];
  const versions = versionsOf(row);
  const video = versions.find((v) => v.id === id) ?? row;
  const [autoplay, setAutoplay] = useState(false);
  const [started, setStarted] = useState(false);
  /** 再生画面が断った動画 (YouTube で非公開・埋め込み不可、R2 のコピーが読めない)。手元の元のファイルがあればそちらで再生する */
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [showAbove, setShowAbove] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const [toastBar, say] = useToast();
  const phone = usePhone();
  const drive = useDriveWide("btn-secondary max-md:flex-1");

  // 見ながらの保存では描き直しを返さない (再生が止まるため)。離れるときに 1 回だけ、手元に残っているほかの画面ごと新しくする
  const { marks: reads, save: saveRead, noteDone, onWrote } = useVideoReads(savedMarks, { via, say });
  const { clips, add, edit, remove } = useMediaClips(savedClips, { say, onWrote, time: (_, range) => rangeText(range) });
  const markOf = (v: WatchVideo): VideoMark => ({ ...(reads[v.id] ?? NO_VIDEO_MARK), clips: clips[v.id]?.length ?? 0 });
  const markOfRow = (v: WatchVideo): VideoMark => (v.others ? rowMark(v, Object.fromEntries(versionsOf(v).map((x) => [x.id, markOf(x)]))) : markOf(v));
  const mark = markOf(video);
  /** 「クリップし切った」を付ける動画。行に 1 つ (ミニライブだけは 1 本ずつ) */
  const marked = group.doneEach ? video : row;
  const done = group.doneEach ? mark.done : markOfRow(row).done;
  const viewpoint = useViewpoint(current);
  const picked = viewpoints.find((v) => v.id === viewpoint.id && !v.archived) ?? null;

  // ---------- 続きから ----------
  const handle = useRef<PlayerHandle | null>(null);
  /** 動画ごとの始める所。開くときに決める */
  const starts = useRef(new Map<string, number>());
  const videoRef = useRef(video);
  videoRef.current = video;
  const { begin, finish, tell, remember, leave } = useKeepPlace(() => {
    const at = handle.current?.time() ?? null;
    return at === null ? null : { id: videoRef.current.id, at, nearlyDone: handle.current!.nearlyDone() };
  }, saveRead);
  /** 動画ごとの、開いたときの続きの時刻 */
  const resumes = useRef(new Map<string, number>());
  const open = (v: string, from?: number) => {
    const resume = resumeAt(reads[v], lastWatchedOf(v));
    const at = from ?? resume;
    resumes.current.set(v, resume);
    starts.current.set(v, at);
    begin(v, at);
  };
  const startAt = useCallback((v: string) => starts.current.get(v) ?? 0, []);

  // 一覧から押して来たときだけ、続けて再生する
  useEffect(() => {
    if (takePlayRequest()) setAutoplay(true);
    open(videoRef.current.id, from ?? undefined);
    setStarted(true);
    // 開いたときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- 切り替える ----------
  const byOf = (v: WatchVideo) => (failed.has(v.id) && v.by !== "drive" ? (v.drive ? "drive" : null) : v.by);
  const by = byOf(video);
  const step = (d: 1 | -1) => {
    for (let i = index + d; list[i]; i += d) if (byOf(list[i])) return list[i];
    return null;
  };
  const down = step(1), up = step(-1);
  const [prev, next] = group.downward ? [up, down] : [down, up];

  const show = (v: WatchVideo) => {
    leave();
    if (v !== video) setJump(NO_JUMP);
    open(v.id);
    setAutoplay(true);
    replaceUrl(videoHref(v, via));
  };
  const select = (v: WatchVideo) => {
    clipForm.close();
    show(v);
    screen.current?.scrollIntoView({ block: "nearest" });
  };

  /** Drive は、枠を作り直して移る */
  const [jump, setJump] = useState(NO_JUMP);
  const driveFrom = jump.id === video.id ? jump : { sec: startAt(video.id), run: 0 };
  const seek = (sec: number) => {
    if (by === "drive") setJump((j) => ({ id: video.id, sec, run: j.run + 1 }));
    else handle.current?.seek(sec);
    screen.current?.scrollIntoView({ block: "nearest" });
  };
  const time = useCallback(() => handle.current?.time() ?? null, []);

  useEffect(() => {
    // 「前に開いた回」に出す。クリップの時刻から開いても、続きの時刻は替えない
    if (started && by) rememberWatched(video.id, resumes.current.get(video.id));
    document.title = `${videoTitle(video)} | Akashic`;
  }, [video, by, started]);

  // PC は右の一覧だけを送って、今の 1 本を見える所に置く
  useLayoutEffect(() => {
    const box = side.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (box && row && box.scrollHeight > box.clientHeight) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 120;
  }, [video.id]);

  // ---------- クリップ ----------
  const clipForm = useClipForm<WatchVideo>({ add, edit, remove });
  const openForm = (clip: MediaClipView | null) => {
    const at = time();
    clipForm.open(video, clip, clip ?? { start: at === null ? null : Math.floor(at), end: null }, PLAIN);
  };
  const other = clipForm.target && clipForm.target.id !== video.id ? clipForm.target : null;
  const card = clipForm.card({
    now: by !== "drive" && !other ? time : undefined,
    hint: other ? `「${videoTitle(other)}」のクリップです` : by === "drive" ? "映像に出ている時刻を、数字だけで入れられます（1234 で 12:34）。空でも残せます。" : undefined,
  });

  /** 「済みにして次へ」の行き先。1 本ずつ済みにするまとまりでは、同じ行でまだのものが先 */
  const afterDone = (group.doneEach && picked && versions.find((v) => v !== video && byOf(v) && !markOf(v).done[picked.id])) || next;
  const finishAndNext = async (viewpointId: string, to: WatchVideo) => {
    noteDone(marked.id, viewpointId, true);
    select(to);
    if ((await write({ kind: "mark-video", assetId: marked.id, done: true, viewpointId })).ok) return;
    noteDone(marked.id, viewpointId, false);
    say({ text: `「${videoTitle(video)}」の印を保存できませんでした` });
  };

  const above = showAbove ? 0 : Math.max(0, index - ABOVE);
  const unit = videos.some((v) => v.no !== null) ? "回" : "動画";
  const stepButton = (v: WatchVideo | null, label: string) => (
    <button type="button" className="btn-secondary max-md:flex-1" disabled={!v} onClick={() => v && select(v)}>
      {label}
    </button>
  );

  return (
    <>
      <div className={cn("tap-scope", styles.player)} onPointerDownCapture={clipForm.onPointerDownCapture}>
        <div className={styles.columns}>
          <div className="min-w-0">
            <PageBackLink href={group.live && video.live ? watchHref(video.live) : groupHref(key, video.clip, narrowed ? `state=${filter.state}` : "")} className="section-link mb-1">
              ← {group.live ? "ライブ" : group.name}へ
            </PageBackLink>
            <div ref={screen} className={cn(styles.screen, by === "drive" && styles.drive)}>
              {started && by === "youtube" && (
                <YouTubePlayer
                  assetId={video.id}
                  videoId={video.yt!}
                  autoplay={autoplay}
                  startAt={startAt}
                  onAt={remember}
                  onEnded={() => {
                    finish(video.id);
                    if (next) show(next);
                  }}
                  onFailed={() => setFailed((f) => new Set(f).add(video.id))}
                  handle={handle}
                />
              )}
              {started && by === "file" && (
                <FilePlayer
                  key={video.id}
                  assetId={video.id}
                  poster={video.thumb}
                  autoplay={autoplay}
                  startAt={startAt}
                  onAt={remember}
                  onEnded={() => {
                    finish(video.id);
                    if (next) show(next);
                  }}
                  onFailed={() => setFailed((f) => new Set(f).add(video.id))}
                  handle={handle}
                />
              )}
              {started && by === "drive" && <DrivePlayer key={video.id} video={video} autoplay={autoplay} from={driveFrom} wide={drive.wide} onClose={drive.close} />}
              {!by && (
                <div className={styles.notice}>
                  <p>{video.by ? "YouTube の再生画面を出せませんでした。非公開になったか、埋め込みが止められているかもしれません。" : "YouTube で非公開になっているので、ここでは再生できません。"}</p>
                  <a href={youtubeHref(video.yt!)} target="_blank" rel="noopener noreferrer" className="btn">
                    YouTube で開く
                  </a>
                </div>
              )}
            </div>
            <h1 className="mt-3 text-lg font-bold leading-normal md:text-xl">{videoTitle(video)}</h1>
            <p className="meta">
              {[group.name, video.disc, !group.dated && video.date && formatDateJa(new Date(`${video.date}T00:00:00Z`)) + (video.time ? ` ${video.time}` : ""), versions.length === 1 && video.cut, video.sec && formatTime(video.sec)].filter(Boolean).join("　")}
            </p>
            {versions.length > 1 && (
              <div role="group" aria-label={group.live ? "映像" : "見る範囲"} className="mt-2 flex flex-wrap gap-1.5">
                {versions.map((v) => {
                  const count = clips[v.id]?.length ?? 0;
                  return (
                    <button key={v.id} type="button" className="chip" aria-pressed={v === video} onClick={() => v !== video && select(v)}>
                      {[v.cut, v.sec && formatTime(v.sec), count > 0 && `クリップ ${count}`].filter(Boolean).join("　")}
                    </button>
                  );
                })}
              </div>
            )}
            {video.saved && (
              <p className="meta flex flex-wrap items-center gap-x-3">
                保存した版を流しています。クリップの時刻も、この版の時刻で付きます。
                <a href={youtubeHref(video.yt!)} target="_blank" rel="noopener noreferrer" className="section-link tap">
                  YouTube の版を開く
                </a>
              </p>
            )}
            {by === "drive" && driveFrom.sec > 0 && (
              <p className="meta flex flex-wrap items-center gap-x-3">
                {formatTime(driveFrom.sec)} から出しています
                <button type="button" className="section-link tap" onClick={() => seek(0)}>
                  はじめから
                </button>
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2.5">
              {canClip && (
                <div className={styles.cut}>
                  <ClipNowButton key={video.id} read={time} format={formatTime} onPress={() => openForm(null)} />
                </div>
              )}
              {stepButton(prev, `前の${unit}`)}
              {stepButton(next, `次の${unit}`)}
              {by === "drive" && drive.button}
            </div>
            {!phone && card}

            <section className="mt-6">
              <div className="section-head section-head--rule !mb-0">
                <h2 className="!text-lg">この動画のクリップ</h2>
              </div>
              <MediaClipList clips={clips[video.id] ?? NO_CLIPS} time={rangeText} canEdit={canClip} onSeek={seek} onEdit={openForm} empty={canClip ? "まだありません。見ながら上のボタンを押すと、時刻つきで残せます。" : "まだありません。"} />
            </section>

            <div className="mt-5 grid gap-3">
              <SeenToggle
                key={`seen ${video.id}`}
                seen={!!mark.readAt}
                position={by === "drive" ? mark.position : null}
                durationSec={video.sec}
                onSeen={(seen) => {
                  saveRead(video.id, seen ? { read: true } : { unread: true });
                  tell(video.id, seen);
                }}
                onPosition={(sec) => {
                  rememberWatched(video.id, sec);
                  saveRead(video.id, { position: sec });
                  say({ text: sec > 0 ? `次は ${formatTime(sec)} から出します` : "続きの時刻を消しました" });
                }}
              />
              <ViewpointMark
                key={`mark ${marked.id}`}
                sourceKey="video"
                itemKey={marked.id}
                viewpoints={viewpoints}
                current={viewpoint.id}
                onChoose={viewpoint.choose}
                done={done}
                canMark={canClip}
                canEdit={canEditViewpoints}
                save={(_, assetId, done, viewpointId) => write({ kind: "mark-video", assetId, done, viewpointId })}
                onMark={(viewpointId, done) => noteDone(marked.id, viewpointId, done)}
                onFailed={() => !(group.doneEach ? [video] : versions).includes(videoRef.current) && say({ text: `「${videoTitle(video)}」の印を保存できませんでした` })}
              />
              {picked && canClip && afterDone && !done[picked.id] && (
                <NextButton label="済みにして次へ" title={versions.includes(afterDone) ? afterDone.cut! : videoTitle(afterDone)} onClick={() => finishAndNext(picked.id, afterDone)} />
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-6">
              <Link href={`/assets/${video.id}`} prefetch={false} className="section-link tap">
                素材を開く
              </Link>
              {by === "drive" || by === "file" ? (
                <a href={driveHref(video.drive!)} target="_blank" rel="noopener noreferrer" className="section-link tap">
                  Drive で開く
                </a>
              ) : (
                <a href={youtubeHref(video.yt!)} target="_blank" rel="noopener noreferrer" className="section-link tap">
                  YouTube で開く
                </a>
              )}
              {lives[video.id] && (
                <Link href={watchHref(lives[video.id])} prefetch={false} className="section-link tap">
                  {group.live ? "このライブを開く" : "このライブを曲ごとに見る"}
                </Link>
              )}
            </div>
            {by === "drive" && video.sec === null && <p className="meta">Drive が再生の準備をしていることがあります。映らないときは「Drive で開く」を押してください。</p>}
          </div>

          <div ref={side} className={styles.side}>
            <div className="section-head section-head--rule !mb-0">
              <h2 className="!text-lg">{group.name}</h2>
            </div>
            {narrowed && (
              <p className="meta flex flex-wrap items-center justify-between gap-x-3">
                {videoStateLabel(filter.state, viewpoints.find((v) => v.id === filter.viewpoint)?.name ?? null)}　{index + 1} / {list.length}
                <button
                  type="button"
                  className="section-link tap"
                  onClick={() => {
                    setNarrowed(null);
                    replaceUrl(videoHref(video));
                  }}
                >
                  全部を並べる
                </button>
              </p>
            )}
            {above > 0 && (
              <button type="button" className="section-link tap" onClick={() => setShowAbove(true)}>
                もっと新しい{unit}
              </button>
            )}
            <ul>
              {list.slice(above).map((v) => (
                <VideoRow key={v.id} video={v} thisYear={thisYear} current={v === row} mark={markOfRow(v)} viewpoint={picked} via={via} onSelect={(v) => (v === row ? screen.current?.scrollIntoView({ block: "nearest" }) : select(v))} />
              ))}
            </ul>
          </div>
        </div>
      </div>
      {/* .player の中に置くと、古い iOS では画面の下に固定できない */}
      {phone && card && <div className="tap-scope">{card}</div>}
      {toastBar}
    </>
  );
}
