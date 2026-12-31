"use client";

import { memo, useRef } from "react";
import { Scissors } from "lucide-react";
import { rangeText } from "@/lib/look-back/media-time";
import type { TalkClipView, TalkMessageView } from "@/lib/look-back/talks";
import { cn } from "@/lib/utils";
import own from "../talk.module.css";
import { TalkMedia, type PlayFrom } from "./talk-media";

/** トーク 1 件。月に 600 件を超えることがあるので、変わった 1 件だけを描き直す */
export const TalkMessage = memo(function TalkMessage({
  m,
  picked,
  anchor,
  clipped,
  notes,
  onPick,
  onOpenPhoto,
}: {
  m: TalkMessageView;
  picked: boolean;
  /** いま足した 1 件。クリップの欄は、ここのそばに出す */
  anchor: boolean;
  clipped: boolean;
  /** この 1 件の下に書くクリップ (まとめたものは、最後の 1 件の下) */
  notes: TalkClipView[];
  /** クリップできない人には渡さない */
  onPick?: (id: string) => void;
  onOpenPhoto: (m: TalkMessageView) => void;
}) {
  const playFrom = useRef<PlayFrom | null>(null);
  const text = m.body || (m.kind === "text" ? "（文がありません）" : "");
  return (
    <li className={cn(own.message, m.mention && own.other, clipped && own.clipped, picked && own.picked)} data-id={m.id} data-at={m.at} data-own={m.mention ? undefined : ""}>
      <div className="min-w-0">
        <p className={own.when}>
          {m.by && <span>{m.by}</span>}
          {m.time}
        </p>
        <div data-hl={anchor ? "pick" : undefined} className={own.body}>
          {m.kind === "image" &&
            (m.thumb ? (
              <button type="button" className={own.photo} onClick={() => onOpenPhoto(m)} aria-label={`${m.time} の写真を大きく見る`}>
                <img src={m.thumb} alt="" loading="lazy" decoding="async" />
              </button>
            ) : (
              <p className={own.none}>写真（ここでは見られません）</p>
            ))}
          {(m.kind === "video" || m.kind === "audio") && <TalkMedia m={m} playFrom={playFrom} />}
          {text && <p className={own.bubble}>{text}</p>}
          {m.transcript && <p className={own.bubble}>{m.transcript}</p>}
        </div>
        {notes.map((c) => (
          <p key={c.id} className={own.note}>
            クリップ済{c.size > 1 && `（${c.size}件まとめて）`}
            {c.start !== null && (
              <>
                {"　"}
                <button type="button" className={cn("tap", own.noteTime)} title="この時刻から再生する" onClick={() => playFrom.current?.(c.start!)}>
                  {rangeText(c)}
                </button>
              </>
            )}
            {c.note && `　${c.note}`}
          </p>
        ))}
      </div>
      {onPick && (
        <button type="button" className={own.scissors} aria-pressed={picked} aria-label={`${m.by}${m.time} の 1 件をクリップ`} onClick={() => onPick(m.id)}>
          <Scissors size={18} aria-hidden />
        </button>
      )}
    </li>
  );
});
