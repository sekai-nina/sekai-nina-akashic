"use client";

import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { flushSync } from "react-dom";
import { Pause, Play } from "lucide-react";
import { DriveFrame, useDriveWide } from "@/components/drive-frame";
import { formatTime } from "@/lib/video/watch";
import type { TalkMessageView } from "@/lib/look-back/talks";
import own from "../talk.module.css";

type Media = Pick<TalkMessageView, "id" | "kind" | "src" | "drive" | "thumb" | "sec" | "time">;

/** 期限の切れた URL を 1 度だけ取り直して、同じ所から続ける。それでもだめなら、押したときにもう一度取り直す */
function useFresh(id: string, src: string) {
  const [now, setNow] = useState(src);
  const [failed, setFailed] = useState(false);
  const tried = useRef(false);
  const retry = async (el: HTMLMediaElement) => {
    tried.current = true;
    const at = el.currentTime;
    const got = await fetch(`/api/look-back/talk?id=${encodeURIComponent(id)}`).then((r) => r.json()).catch(() => null);
    if (!got?.src) return setFailed(true);
    flushSync(() => {
      setFailed(false);
      setNow(got.src);
    });
    el.load();
    el.currentTime = at;
    void el.play().catch(() => {});
  };
  return {
    src: now,
    failed,
    retry,
    onError: (el: HTMLMediaElement) => (tried.current ? setFailed(true) : void retry(el)),
    onPlaying: () => {
      tried.current = false;
    },
  };
}

/** 1 つ流したら、ほかは止める */
function onlyOne(el: HTMLMediaElement) {
  for (const other of document.querySelectorAll<HTMLMediaElement>("main audio, main video")) if (other !== el) other.pause();
}

/** その時刻から再生する。クリップの時刻を押したとき */
export type PlayFrom = (sec: number) => void;

/** 押すまで中身を読まない。元のファイルしか無いものは、Drive の再生画面をその場に出す */
export function TalkMedia({ m, playFrom }: { m: Media; playFrom: Ref<PlayFrom> }) {
  if (m.src) return m.kind === "audio" ? <Voice m={m} src={m.src} playFrom={playFrom} /> : <Video m={m} src={m.src} playFrom={playFrom} />;
  if (m.drive) return <Original m={m} drive={m.drive} playFrom={playFrom} />;
  return <p className={own.none}>{m.kind === "video" ? "動画" : "声"}（ここでは再生できません）</p>;
}

/** Drive の再生画面。途中から出すときは、枠を作り直す */
function Original({ m, drive, playFrom }: { m: Media; drive: string; playFrom: Ref<PlayFrom> }) {
  const [open, setOpen] = useState<{ sec: number; run: number } | null>(null);
  useImperativeHandle(playFrom, () => (sec) => setOpen((o) => ({ sec, run: (o?.run ?? 0) + 1 })), []);
  const show = () => setOpen({ sec: 0, run: 0 });
  const full = useDriveWide("section-link tap inline-flex items-center gap-1");
  const label = m.kind === "video" ? "動画" : "声";
  if (open) {
    return (
      <>
        <div className={m.kind === "video" ? own.frame : own.voiceFrame}>
          <DriveFrame key={open.run} src={open.sec > 0 ? `${drive}${drive.includes("?") ? "&" : "?"}t=${open.sec}` : drive} title={`${m.time} の${label}`} wide={full.wide} turn={false} onClose={full.close} />
        </div>
        {m.kind === "video" && full.button}
      </>
    );
  }
  return m.kind === "video" ? (
    <Poster m={m} onOpen={show} />
  ) : (
    <button type="button" className={own.media} onClick={show} aria-label={`${m.time} の声を再生`}>
      <span className={own.play} aria-hidden>
        <Play size={18} fill="currentColor" />
      </span>
      声
    </button>
  );
}

function Poster({ m, onOpen }: { m: Media; onOpen: () => void }) {
  return (
    <button type="button" className={own.photo} onClick={onOpen} aria-label={`${m.time} の動画を再生`}>
      {m.thumb && <img src={m.thumb} alt="" loading="lazy" decoding="async" />}
      <span className={own.play} aria-hidden>
        <Play size={18} fill="currentColor" />
      </span>
      <span className={own.length}>動画{m.sec ? `　${formatTime(m.sec)}` : ""}</span>
    </button>
  );
}

function Video({ m, src, playFrom }: { m: Media; src: string; playFrom: Ref<PlayFrom> }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  const fresh = useFresh(m.id, src);
  const play = (from?: number) => {
    // iPhone は、押した流れの中で play() を呼ばないと音つきで始まらない
    flushSync(() => setOpen(true));
    const el = ref.current;
    if (!el) return;
    if (from !== undefined) moveTo(el, from);
    void el.play().catch(() => {});
  };
  useImperativeHandle(playFrom, () => (sec) => play(sec));
  if (!open) return <Poster m={m} onOpen={() => play()} />;
  return (
    <>
      <div className={own.photo}>
        <video ref={ref} src={fresh.src} poster={m.thumb ?? undefined} controls playsInline preload="none" onPlay={(e) => onlyOne(e.currentTarget)} onError={(e) => fresh.onError(e.currentTarget)}
        onPlaying={fresh.onPlaying} />
      </div>
      {fresh.failed && (
        <button type="button" className="section-link tap" onClick={() => ref.current && void fresh.retry(ref.current)}>
          動画を読み込めませんでした。もう一度読み込む
        </button>
      )}
    </>
  );
}

/** まだ読み込んでいなければ、長さが分かってから移る (Safari は先に入れた位置を忘れることがある) */
function moveTo(el: HTMLMediaElement, sec: number) {
  if (el.readyState >= 1) el.currentTime = sec;
  else el.addEventListener("loadedmetadata", () => (el.currentTime = sec), { once: true });
}

function Voice({ m, src, playFrom }: { m: Media; src: string; playFrom: Ref<PlayFrom> }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(m.sec ?? 0);
  // preload="none" を守らないブラウザーがあるので、押すまで URL を渡さない
  const [started, setStarted] = useState(false);
  const fresh = useFresh(m.id, src);
  const playing = on && !fresh.failed;
  const play = (from?: number) => {
    const el = ref.current;
    if (!el) return;
    // iPhone は、押した流れの中で play() を呼ばないと始まらない
    if (!started) flushSync(() => setStarted(true));
    if (from !== undefined) {
      setAt(from);
      moveTo(el, from);
    }
    void el.play().catch(() => {});
  };
  useImperativeHandle(playFrom, () => (sec) => play(sec));
  return (
    <div className={own.media}>
      <audio
        ref={ref}
        src={started ? fresh.src : undefined}
        preload="none"
        onPlay={(e) => {
          onlyOne(e.currentTarget);
          setOn(true);
        }}
        onPause={() => setOn(false)}
        onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setLength(e.currentTarget.duration)}
        onError={(e) => fresh.onError(e.currentTarget)}
        onPlaying={fresh.onPlaying}
      />
      <button type="button" className={own.play} aria-label={`${m.time} の声を${playing ? "止める" : "再生"}`} onClick={() => {
          const el = ref.current;
          if (!el) return;
          if (fresh.failed) void fresh.retry(el);
          else if (on) el.pause();
          else play(started || at === 0 ? undefined : at);
        }}>
        {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
      </button>
      <span className={own.small}>{fresh.failed ? "読み込めませんでした" : "声"}</span>
      <input
        type="range"
        className={own.seek}
        aria-label="再生する所"
        aria-valuetext={formatTime(at)}
        min={0}
        max={length || 1}
        step={0.1}
        value={Math.min(at, length || 1)}
        disabled={!length}
        onChange={(e) => {
          const to = Number(e.target.value);
          setAt(to);
          if (ref.current) ref.current.currentTime = to;
        }}
      />
      <span className={own.small}>
        {formatTime(at)}
        {length > 0 && ` / ${formatTime(length)}`}
      </span>
    </div>
  );
}
