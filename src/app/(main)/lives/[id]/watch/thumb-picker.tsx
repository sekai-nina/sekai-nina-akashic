"use client";

import { useState, useTransition } from "react";
import type { LiveThumbView } from "@/lib/live/thumbs";
import { LiveThumbImage } from "../../live-thumb-image";
import { chooseLiveThumbAction } from "./actions";

/** ライブの一覧に出す 1 枚を替える。閉じている間は、絵を読み込まない */
export function ThumbPicker({ liveId, thumbs }: { liveId: string; thumbs: LiveThumbView[] }) {
  const [open, setOpen] = useState(false);
  const [saving, save] = useTransition();
  const [error, setError] = useState("");
  // 先頭が一覧に出ているもの。押すたびに並びが動かないよう、開いたときの順のまま出す
  const [order, setOrder] = useState<string[]>([]);
  const shown = [...thumbs].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

  const choose = (id: string | null) =>
    save(async () => {
      const res = await chooseLiveThumbAction(liveId, id).catch(() => ({ ok: false as const, error: "通信できませんでした。もう一度押してください" }));
      setError(res.ok ? "" : res.error);
    });

  return (
    <div className="mt-4">
      <button
        type="button"
        className="section-link tap"
        aria-expanded={open}
        onClick={() => {
          setOrder(thumbs.map((t) => t.id));
          setOpen(!open);
        }}
      >
        一覧の絵を替える
      </button>
      {open && (
        <>
          <p className="meta mt-2 flex flex-wrap items-center gap-x-4">
            <span>押した絵が、ライブの一覧に出ます。{saving && "保存しています…"}</span>
            {thumbs[0].chosen && (
              <button type="button" className="section-link tap" disabled={saving} onClick={() => choose(null)}>
                自動に戻す
              </button>
            )}
          </p>
          {error && (
            <p className="mt-1 text-sm text-red-700" role="alert">
              {error}
            </p>
          )}
          <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {shown.map((t) => {
              const current = t.id === thumbs[0].id;
              return (
                <li key={t.id}>
                  <button type="button" aria-pressed={current} disabled={saving} onClick={() => !current && choose(t.id)} className="block w-full text-left">
                    <LiveThumbImage thumb={t} className={`block aspect-video w-full rounded-lg bg-slate-200 ${current ? "ring-[3px] ring-teal-600 ring-offset-2" : ""}`} />
                    <span className="meta mt-1 block">
                      {current && <span className="font-bold text-teal-600">いまの絵　</span>}
                      {t.caption}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
