"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { LEAD_IN_SEC, type LiveSongClipView } from "@/lib/live/song-clips";
import { canSaveToPhotos, readVideo, shareVideo } from "@/lib/live/share-video";
import { clock } from "@/lib/live/watch";
import { songClipDownloadAction } from "./actions";

type State =
  | { step: "idle" }
  | { step: "preparing" }
  /** 動画を読み込んでいる。曲が次へ進んでも続ける */
  | { step: "loading"; percent: number }
  | { step: "ready"; file: File }
  | { step: "shared" }
  | { step: "started"; instead: boolean }
  | { step: "failed"; error: string };

/**
 * いまの曲の動画を端末に保存する。iPhone は動画を読み込んでから共有の画面を開き、「ビデオを保存」で「写真」に入れる。
 * ほかの端末と、iPhone で共有が使えないときは、期限つきの URL を開いてダウンロードにする。どちらも動画は Vercel を通らない
 */
export function SaveVideo({ clip }: { clip: LiveSongClipView }) {
  const [state, setState] = useState<State>({ step: "idle" });
  /** 保存している曲。準備の間に再生が次の曲へ進むので、いまの曲とは別に持つ */
  const [saving, setSaving] = useState(clip);
  const job = useRef<AbortController | null>(null);
  const busy = state.step === "preparing" || state.step === "loading" || state.step === "ready";
  const other = saving.id !== clip.id;

  useEffect(() => () => job.current?.abort(), []);

  function cancel() {
    job.current?.abort();
    setState({ step: "idle" });
  }

  async function save() {
    job.current?.abort();
    const mine = (job.current = new AbortController());
    setSaving(clip);
    setState({ step: "preparing" });
    const res = await songClipDownloadAction(clip.id).catch(() => null);
    if (mine.signal.aborted) return;
    if (!res?.ok) return setState({ step: "failed", error: res?.error ?? "準備できませんでした。通信を確かめて、もう一度押してください" });
    const download = (instead: boolean) => {
      // ダウンロードになる URL なので、画面は移らない。再生も止まらない
      window.location.assign(res.url);
      setState({ step: "started", instead });
    };
    if (!canSaveToPhotos(clip.sizeBytes)) return download(false);
    setState({ step: "loading", percent: 0 });
    let file: File;
    try {
      file = await readVideo(res.url, res.fileName, clip.sizeBytes, mine.signal, (percent) => !mine.signal.aborted && setState({ step: "loading", percent }));
    } catch {
      return mine.signal.aborted ? undefined : download(true);
    }
    if (mine.signal.aborted) return;
    setState({ step: "ready", file });
  }

  async function share(file: File) {
    const result = await shareVideo(file);
    if (result === "shared") setState({ step: "shared" });
    if (result === "failed") setState({ step: "failed", error: "共有の画面を開けませんでした。もう一度「保存」を押してください" });
    // 選ばずに閉じたときは、もう一度開けるように残す
  }

  const name = other ? `「${saving.title}」の` : "";
  return (
    <>
      <button type="button" className="chip" onClick={save} disabled={busy} aria-label={`動画を保存 ${size(clip.sizeBytes)}`}>
        <Download size={14} aria-hidden />
        {state.step === "preparing" ? "準備中…" : `保存 ${size(clip.sizeBytes)}`}
      </button>
      {/* 並びの最後の行に出す */}
      {state.step === "loading" && (
        <div className="order-last flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span role="status">
            {name}動画を読み込み中 {state.percent}%
          </span>
          <progress className="h-2 min-w-24 flex-1" max={100} value={state.percent} aria-label="読み込みの進み" />
          <button type="button" className="chip" onClick={cancel}>
            中止
          </button>
        </div>
      )}
      {state.step === "ready" && (
        <div className="order-last flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span role="status">{name}準備ができました。「写真に保存」を押して「ビデオを保存」を選ぶと、「写真」に入ります。</span>
          <button type="button" className="chip" onClick={() => share(state.file)}>
            写真に保存
          </button>
          <button type="button" className="chip" onClick={cancel}>
            やめる
          </button>
        </div>
      )}
      {state.step === "shared" && !other && (
        <p className="order-last w-full text-sm" role="status">
          「ビデオを保存」を選んだときは、「写真」に入っています。{leadIn(saving)}
        </p>
      )}
      {state.step === "started" && (!other || state.instead) && (
        <p className="order-last w-full text-sm" role="status">
          {state.instead && `${name}動画を「写真」に直接入れられなかったので、`}ダウンロードを始めました。iPhone では「ファイル」に入り、そこで開いて共有から「ビデオを保存」を押すと「写真」に入ります。
          {leadIn(saving)}
        </p>
      )}
      {state.step === "failed" && (
        <p className="order-last w-full text-sm text-red-700" role="alert">
          {other && `「${saving.title}」: `}
          {state.error}
        </p>
      )}
    </>
  );
}

const size = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const leadIn = (clip: LiveSongClipView) => (clip.headSec >= LEAD_IN_SEC ? `曲の前の ${clock(clip.headSec)} も入っています。` : "");
