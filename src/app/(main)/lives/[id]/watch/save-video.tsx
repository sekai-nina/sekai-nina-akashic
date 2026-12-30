"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { LEAD_IN_SEC, type LiveSongClipView } from "@/lib/live/song-clips";
import { clock } from "@/lib/live/watch";
import { songClipDownloadAction } from "./actions";

/**
 * いまの曲の動画を端末に保存する。期限つきの URL を開くとブラウザのダウンロードになり、動画は Vercel を通らない。
 * iPhone の「写真」へ直接入れるには、動画をまるごとページに読み込む必要があり、R2 の CORS の設定が要る (docs/live-songs.md)
 */
export function SaveVideo({ clip }: { clip: LiveSongClipView }) {
  const [state, setState] = useState<"idle" | "preparing" | "started" | "failed">("idle");
  const [error, setError] = useState("");

  async function save() {
    setState("preparing");
    const res = await songClipDownloadAction(clip.id).catch(() => null);
    if (!res?.ok) {
      setError(res?.error ?? "準備できませんでした。通信を確かめて、もう一度押してください");
      return setState("failed");
    }
    // ダウンロードになる URL なので、画面は移らない。再生も止まらない
    window.location.assign(res.url);
    setState("started");
  }

  return (
    <>
      <button type="button" className="chip" onClick={save} disabled={state === "preparing"} aria-label={`動画を保存 ${size(clip.sizeBytes)}`}>
        <Download size={14} aria-hidden />
        {state === "preparing" ? "準備中…" : `保存 ${size(clip.sizeBytes)}`}
      </button>
      {/* 並びの最後の行に出す */}
      {state === "started" && (
        <p className="order-last w-full text-sm" role="status">
          ダウンロードを始めました。iPhone では「ファイル」に入り、そこで開いて共有から「ビデオを保存」を押すと「写真」に入ります。
          {clip.headSec >= LEAD_IN_SEC && `曲の前の ${clock(clip.headSec)} も入っています。`}
        </p>
      )}
      {state === "failed" && (
        <p className="order-last w-full text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

const size = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;
