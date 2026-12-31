"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PageBackLink } from "@/components/page-back-link";
import { replaceUrl } from "@/components/use-page-back";
import { cn, formatDateJa } from "@/lib/utils";
import { formatTime } from "@/lib/video/watch";
import { watchGroup, type WatchGroupKey } from "@/lib/watch/groups";
import { driveHref, groupHref, videoHref, videoTitle, youtubeHref, type WatchVideo } from "@/lib/watch/video";
import { takePlayRequest } from "../../../lives/play-request";
import { rememberWatched } from "../../last-watched";
import { VideoRow } from "../../video-row";
import styles from "../../watch.module.css";
import { DrivePlayer } from "./drive-player";
import { YouTubePlayer } from "./youtube-player";

/** スマホの下の一覧で、今の 1 本より上に出す数 */
const ABOVE = 2;

/** 1 本の再生と、同じまとまりの一覧。別の回へは画面を移らずに切り替える (YouTube は続けて再生できる) */
export function Player({ initialId, group: key, videos, lives, thisYear }: { initialId: string; group: WatchGroupKey; videos: WatchVideo[]; lives: Record<string, string>; thisYear: string }) {
  const group = watchGroup(key)!;
  // 今の 1 本は URL で決める。切り替えると URL も替わる
  const id = usePathname().split("/").pop();
  const index = Math.max(0, videos.findIndex((v) => v.id === (videos.some((x) => x.id === id) ? id : initialId)));
  const video = videos[index];
  const [autoplay, setAutoplay] = useState(false);
  const [started, setStarted] = useState(false);
  /** YouTube が断った動画 (非公開・埋め込み不可)。手元の写しがあればそちらで再生する */
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [showAbove, setShowAbove] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);

  // 一覧から押して来たときだけ、続けて再生する
  useEffect(() => {
    if (takePlayRequest()) setAutoplay(true);
    setStarted(true);
  }, []);

  const playable = useCallback((v: WatchVideo) => !!v.by && !(failed.has(v.id) && !v.drive), [failed]);
  const step = (d: 1 | -1) => {
    for (let i = index + d; videos[i]; i += d) if (playable(videos[i])) return videos[i];
    return null;
  };
  const down = step(1), up = step(-1);
  const [prev, next] = group.downward ? [up, down] : [down, up];

  const select = useCallback((v: WatchVideo) => {
    setAutoplay(true);
    replaceUrl(videoHref(v));
    screen.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const by = failed.has(video.id) && video.by === "youtube" ? (video.drive ? "drive" : null) : video.by;
  useEffect(() => {
    if (by) rememberWatched(video.id);
    document.title = `${videoTitle(video)} | Akashic`;
  }, [video, by]);

  // PC は右の一覧だけを送って、今の 1 本を見える所に置く
  useLayoutEffect(() => {
    const box = side.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (box && row && box.scrollHeight > box.clientHeight) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 120;
  }, [video.id]);

  const from = showAbove ? 0 : Math.max(0, index - ABOVE);
  const unit = videos.some((v) => v.no !== null) ? "回" : "動画";
  const stepButton = (v: WatchVideo | null, label: string) => (
    <button type="button" className="btn-secondary max-md:flex-1" disabled={!v} onClick={() => v && select(v)}>
      {label}
    </button>
  );

  return (
    <div className={cn("tap-scope", styles.player)}>
      <div className={styles.columns}>
        <div className="min-w-0">
          <PageBackLink href={groupHref(key, video.clip)} className="section-link mb-1">
            ← {group.name}へ
          </PageBackLink>
          <div ref={screen} className={cn(styles.screen, by === "drive" && styles.drive)}>
            {started && by === "youtube" && (
              <YouTubePlayer
                assetId={video.id}
                videoId={video.yt!}
                autoplay={autoplay}
                onEnded={() => next && select(next)}
                onFailed={() => setFailed((f) => new Set(f).add(video.id))}
              />
            )}
            {started && by === "drive" && <DrivePlayer key={video.id} video={video} autoplay={autoplay} />}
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
            {[group.name, video.disc, video.date && formatDateJa(new Date(`${video.date}T00:00:00Z`)) + (video.time ? ` ${video.time}` : ""), video.sec && formatTime(video.sec)].filter(Boolean).join("　")}
          </p>
          <div className="mt-3 flex gap-2.5">
            {stepButton(prev, `前の${unit}`)}
            {stepButton(next, `次の${unit}`)}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-6">
            <Link href={`/assets/${video.id}`} prefetch={false} className="section-link tap">
              素材を開く（クリップ）
            </Link>
            {by === "drive" ? (
              <a href={driveHref(video.drive!)} target="_blank" rel="noopener noreferrer" className="section-link tap">
                Drive で開く
              </a>
            ) : (
              <a href={youtubeHref(video.yt!)} target="_blank" rel="noopener noreferrer" className="section-link tap">
                YouTube で開く
              </a>
            )}
            {lives[video.id] && (
              <Link href={`/lives/${lives[video.id]}/watch`} prefetch={false} className="section-link tap">
                このライブを曲ごとに見る
              </Link>
            )}
          </div>
          {by === "drive" && video.sec === null && <p className="meta">Drive が再生の準備をしていることがあります。映らないときは「Drive で開く」を押してください。</p>}
        </div>

        <div ref={side} className={styles.side}>
          <div className="section-head section-head--rule !mb-0">
            <h2 className="!text-lg">{group.name}</h2>
          </div>
          {from > 0 && (
            <button type="button" className="section-link tap" onClick={() => setShowAbove(true)}>
              もっと新しい{unit}
            </button>
          )}
          <ul>
            {videos.slice(from).map((v) => (
              <VideoRow key={v.id} video={v} thisYear={thisYear} current={v === video} onSelect={select} />
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
