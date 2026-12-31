"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Pause, Play } from "lucide-react";
import { DriveFrame } from "@/components/drive-frame";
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

/** 押すまで中身を読まない。元のファイルしか無いものは、Drive の再生画面をその場に出す */
export function TalkMedia({ m }: { m: Media }) {
  const [open, setOpen] = useState(false);
  const label = m.kind === "video" ? "動画" : "声";
  if (m.kind === "audio" && m.src) return <Voice m={m} src={m.src} />;
  if (open && m.drive) {
    return (
      <div className={m.kind === "video" ? own.frame : own.voiceFrame}>
        <DriveFrame src={m.drive} title={`${m.time} の${label}`} />
      </div>
    );
  }
  if (m.kind === "video" && m.src) return <Video m={m} src={m.src} />;
  if (!m.drive) return <p className={own.none}>{label}（ここでは再生できません）</p>;
  return m.kind === "video" ? (
    <Poster m={m} onOpen={() => setOpen(true)} />
  ) : (
    <button type="button" className={own.media} onClick={() => setOpen(true)} aria-label={`${m.time} の声を再生`}>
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

function Video({ m, src }: { m: Media; src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  const fresh = useFresh(m.id, src);
  if (!open) {
    return (
      <Poster
        m={m}
        onOpen={() => {
          // iPhone は、押した流れの中で play() を呼ばないと音つきで始まらない
          flushSync(() => setOpen(true));
          void ref.current?.play().catch(() => {});
        }}
      />
    );
  }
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

function Voice({ m, src }: { m: Media; src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(m.sec ?? 0);
  // preload="none" を守らないブラウザーがあるので、押すまで URL を渡さない
  const [started, setStarted] = useState(false);
  const fresh = useFresh(m.id, src);
  const playing = on && !fresh.failed;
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
          else {
            if (!started) {
              // iPhone は、押した流れの中で play() を呼ばないと始まらない
              flushSync(() => setStarted(true));
              if (at > 0) el.currentTime = at;
            }
            void el.play().catch(() => {});
          }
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
