import { rangeText } from "@/lib/look-back/media-time";
import type { TalkClipView } from "@/lib/look-back/talks";
import { cn } from "@/lib/utils";
import own from "../talk.module.css";

/** 1 つの下に書く、付いているクリップ。時刻を押すと、そこから流す */
export function PieceNotes({ notes, onPlay }: { notes: TalkClipView[]; onPlay: (sec: number) => void }) {
  return notes.map((c) => (
    <p key={c.id} className={own.note}>
      クリップ済{c.size > 1 && `（${c.size}件まとめて）`}
      {c.start !== null && (
        <>
          {"　"}
          <button type="button" className={cn("tap", own.noteTime)} title="この時刻から再生する" onClick={() => onPlay(c.start!)}>
            {rangeText(c)}
          </button>
        </>
      )}
      {c.note && `　${c.note}`}
    </p>
  ));
}
