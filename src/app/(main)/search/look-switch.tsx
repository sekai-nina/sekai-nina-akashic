"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { LinkPending } from "./link-pending";
import type { Look, PhotoSize } from "./look";
import { renewLook, saveLook, usePhotoSize } from "./use-look";

const SIZES: { size: PhotoSize; label: string }[] = [
  { size: "s", label: "小" },
  { size: "m", label: "中" },
  { size: "l", label: "大" },
];

const ITEM = "flex h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-sm font-semibold md:pointer-fine:h-8 md:pointer-fine:min-w-9";
const ON = "bg-teal-700 text-white";
const OFF = "text-slate-500 hover:text-teal-700";

interface Held {
  id: string;
  offset: number;
  /** 合わせたあとの位置。人が送っていなければ、次に押したときも同じ件に合わせる */
  top: number;
}

/**
 * 結果の見え方。一覧と写真は出すものが違うので検索し直すが、写真の小・中・大はその場で並べ直すだけ。
 * 写真の並びは `#${gridId}`、1 件は `data-result` を付けておく (見ていた件を画面に残すため)
 */
export function LookSwitch({ photo, initialSize, listHref, photoHref, gridId, barId }: { photo: boolean; initialSize: PhotoSize; listHref: string; photoHref: string; gridId: string; barId: string }) {
  const size = usePhotoSize(initialSize);
  const held = useRef<Held | null>(null);
  const pending = useRef(false);
  /** 一覧と写真を切り替えた。中身が別物になるので、途中まで送っていたら結果の頭から見せる */
  const toHead = useRef(false);

  useEffect(renewLook, []);

  function leave(view: Look["view"], next?: PhotoSize) {
    toHead.current = true;
    saveLook(view, next);
  }

  useLayoutEffect(() => {
    if (!toHead.current) return;
    toHead.current = false;
    const main = document.querySelector("main");
    const results = document.getElementById(barId)?.parentElement;
    if (!main || !results) return;
    const past = results.getBoundingClientRect().top - main.getBoundingClientRect().top;
    if (past < 0) main.scrollTop += past;
  }, [photo, barId]);

  function pick(next: PhotoSize) {
    const main = document.querySelector("main");
    const line = document.getElementById(barId)?.getBoundingClientRect().bottom ?? 0;
    const grid = document.getElementById(gridId);
    if (main && grid && next !== size) {
      const same = held.current && Math.abs(main.scrollTop - held.current.top) < 2 && grid.querySelector(`[data-result="${CSS.escape(held.current.id)}"]`);
      if (!same) {
        // 結果の頭が見えているなら、何もしなくても先頭が残る
        const cards = grid.getBoundingClientRect().top < line ? [...grid.querySelectorAll<HTMLElement>("[data-result]")] : [];
        const card = cards.find((c) => c.getBoundingClientRect().top >= line - 1) ?? cards.at(-1);
        held.current = card ? { id: card.dataset.result!, offset: Math.max(card.getBoundingClientRect().top, line), top: 0 } : null;
      }
      pending.current = !!held.current;
    }
    saveLook("gallery", next);
  }

  useLayoutEffect(() => {
    if (!pending.current || !held.current) return;
    pending.current = false;
    const main = document.querySelector("main");
    const card = document.getElementById(gridId)?.querySelector(`[data-result="${CSS.escape(held.current.id)}"]`);
    if (!main || !card) return;
    main.scrollTop += card.getBoundingClientRect().top - held.current.offset;
    held.current.top = main.scrollTop;
  }, [size, gridId]);

  return (
    <div role="group" aria-label="見え方" className="flex shrink-0 items-center rounded-full border border-slate-200 bg-white p-0.5">
      <Link scroll={false} href={listHref} onClick={() => leave("list")} className={cn(ITEM, photo ? OFF : ON)} aria-current={photo ? undefined : "true"}>
        <LinkPending>一覧</LinkPending>
      </Link>
      <span aria-hidden className="ml-1 mr-1.5 whitespace-nowrap border-l border-slate-200 pl-2 text-xs text-slate-500 max-[359px]:hidden">写真</span>
      {SIZES.map(({ size: s, label }) =>
        photo ? (
          <button key={s} type="button" onClick={() => pick(s)} aria-pressed={size === s} aria-label={`写真を${label}で並べる`} className={cn(ITEM, size === s ? ON : OFF)}>
            {label}
          </button>
        ) : (
          <Link key={s} scroll={false} href={photoHref} onClick={() => leave("gallery", s)} aria-label={`写真を${label}で並べる`} className={cn(ITEM, OFF)}>
            <LinkPending>{label}</LinkPending>
          </Link>
        )
      )}
    </div>
  );
}
