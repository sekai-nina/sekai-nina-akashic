"use client";

import { useState, type ReactNode } from "react";
import { Play } from "lucide-react";

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** 元の動画は Drive の再生画面で流す (Vercel を通さない)。押すまで読み込まない */
export function ShowPlayer({
  driveId,
  poster,
  title,
  scenes,
  children,
}: {
  driveId: string | null;
  poster: string | null;
  title: string;
  scenes: { id: string; start: number; end: number }[];
  children: ReactNode;
}) {
  const [playing, setPlaying] = useState(false);
  const [all, setAll] = useState(false);
  const [scene, setScene] = useState<string | null>(null);
  const shown = all ? scenes : scenes.slice(0, 12);
  return (
    <>
      <div className="relative aspect-video overflow-hidden bg-slate-900 max-md:-mx-4 max-md:-mt-6 md:rounded-lg">
        {playing && driveId ? (
          <iframe src={`https://drive.google.com/file/d/${driveId}/preview`} title={title} allow="autoplay; fullscreen" allowFullScreen className="h-full w-full" />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} aria-label={`「${title}」を再生`} className="group block h-full w-full">
            {poster && <img src={poster} alt="" className="h-full w-full object-cover" />}
            <span className="absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-teal-600 shadow-md">
              <Play size={28} fill="currentColor" className="ml-1" />
            </span>
          </button>
        )}
      </div>
      {children}
      {scenes.length > 0 && (
        <section className="mt-10">
          <div className="section-head">
            <h2>坂井新奈が写っている所</h2>
            <span className="meta">{scenes.length}か所</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {shown.map((s) => (
              <button key={s.id} type="button" className="chip tabular-nums" aria-pressed={scene === s.id} onClick={() => setScene(s.id)}>
                {clock(s.start)}
              </button>
            ))}
            {!all && scenes.length > shown.length && (
              <button type="button" className="chip !text-teal-600" onClick={() => setAll(true)}>
                ほか {scenes.length - shown.length} か所
              </button>
            )}
          </div>
        </section>
      )}
    </>
  );
}
