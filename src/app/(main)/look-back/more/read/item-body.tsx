"use client";

import { useEffect, useRef, useState } from "react";
import { Scissors } from "lucide-react";
import { Lightbox } from "@/components/lightbox";
import type { MoreItem, MorePiece, MoreText } from "@/lib/look-back/more";
import type { TalkClipView } from "@/lib/look-back/talks";
import { write } from "@/lib/look-back/write";
import { cn } from "@/lib/utils";
import { BlogText } from "../../blog/read/blog-text";
import { ClipForm } from "../../blog/read/clip-form";
import { useTextPick } from "../../blog/read/use-text-pick";
import { oweRefresh } from "../../read-store";
import { PieceNotes } from "../../talk/read/piece-notes";
import { TalkMedia, type PlayFrom } from "../../talk/read/talk-media";
import { usePicks } from "../../talk/read/use-picks";
import talk from "../../talk/talk.module.css";
import type { Toast } from "../../toast";
import look from "../../look-back.module.css";
import own from "./more.module.css";

const NO_NOTES: TalkClipView[] = [];

/** 1 件の中身。声は上に、写真と動画は升目に、文はその下に */
export function ItemBody({ item, canClip, say, onChanged }: { item: MoreItem; canClip: boolean; say: (t: Toast) => void; onChanged: (by: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const { pick, added, clips, onPick, clear, sheet, onPointerDownCapture } = usePicks({ pieces: item.pieces, shown: item.pieces, box, say, onChanged });
  const [photo, setPhoto] = useState<{ piece: MorePiece; small: boolean } | null>(null);
  /** 言葉を選んでいる文。ほかの文や写真を選んだら、前の欄は閉じる */
  const [reading, setReading] = useState<string | null>(null);
  const piece = (p: MorePiece) => (
    <PieceTile
      key={p.id}
      p={p}
      picked={pick.includes(p.id)}
      anchor={p.id === added}
      alone={item.pieces.length === 1 && p.kind === "audio"}
      notes={clips.get(p.id)}
      onPick={canClip ? (id) => { setReading(null); onPick(id); } : undefined}
      onOpen={() => setPhoto({ piece: p, small: !p.large })}
    />
  );
  const voices = item.pieces.filter((p) => p.kind === "audio");
  const pictures = item.pieces.filter((p) => p.kind !== "audio");
  return (
    <div className={own.body} onPointerDownCapture={onPointerDownCapture}>
      <div ref={box} className="relative">
        {voices.map(piece)}
        {pictures.length > 0 && <div className={own.grid}>{pictures.map(piece)}</div>}
        {sheet}
      </div>
      {item.texts.map((t) => (
        <TextBlock key={t.id} text={t} canClip={canClip} active={reading === t.id} onActive={() => { clear(); setReading(t.id); }} say={say} onChanged={onChanged} />
      ))}
      <LooseClips clips={item.loose} />
      {item.pieces.length === 0 && item.texts.length === 0 && <p className="empty">写真・声・本文は、まだ取り込まれていません。</p>}
      <Lightbox
        src={photo && (photo.small ? photo.piece.thumb : photo.piece.large)}
        alt={photo ? `${photo.piece.time} の写真` : ""}
        onClose={() => setPhoto(null)}
        onError={() => setPhoto((p) => p && { ...p, small: true })}
      />
    </div>
  );
}

function PieceTile({ p, picked, anchor, alone, notes, onPick, onOpen }: { p: MorePiece; picked: boolean; anchor: boolean; alone: boolean; notes?: TalkClipView[]; onPick?: (id: string) => void; onOpen: () => void }) {
  const playFrom = useRef<PlayFrom | null>(null);
  return (
    <div className={cn(p.kind === "audio" ? own.voice : own.tile, notes && talk.clipped, picked && talk.picked)} data-id={p.id}>
      <div data-hl={anchor ? "pick" : undefined} className={own.media}>
        {p.kind !== "image" ? (
          <TalkMedia m={p} playFrom={playFrom} />
        ) : p.thumb ? (
          <button type="button" className={talk.photo} onClick={onOpen} aria-label={`${p.time} の写真を大きく見る`}>
            <img src={p.thumb} alt="" loading="lazy" decoding="async" />
          </button>
        ) : (
          <p className={talk.none}>写真（ここでは見られません）</p>
        )}
      </div>
      <div className={own.foot}>
        <p className={own.label}>{!alone && p.time}</p>
        {onPick && (
          <button type="button" className={cn(talk.scissors, own.scissors)} aria-pressed={picked} aria-label={`${p.time} をクリップ`} onClick={() => onPick(p.id)}>
            <Scissors size={18} aria-hidden />
          </button>
        )}
      </div>
      <PieceNotes notes={notes ?? NO_NOTES} onPlay={(sec) => playFrom.current?.(sec)} />
    </div>
  );
}

/** 文の中の場所が分からないクリップ。言葉とメモだけ出す */
function LooseClips({ clips }: { clips: MoreItem["loose"] }) {
  return clips.map((c) => (
    <p key={c.id} className={talk.note}>
      クリップ済{c.text && `　「${c.text}」`}
      {c.note && `　${c.note}`}
    </p>
  ));
}

function TextBlock({ text, canClip, active, onActive, say, onChanged }: { text: MoreText; canClip: boolean; active: boolean; onActive: () => void; say: (t: Toast) => void; onChanged: (by: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const { pick, setPick, selecting, tapLine, pointer } = useTextPick(box, text.content, canClip);
  const [clips, setClips] = useState(text.clips);
  const [note, setNote] = useState("");
  const wake = useRef(onActive);
  wake.current = onActive;
  // 選び始めたら、ほかの欄を閉じてもらう。ほかが選ばれたら、自分が閉じる
  useEffect(() => {
    if (pick) wake.current();
  }, [pick]);
  useEffect(() => {
    if (!active) setPick(null);
  }, [active, setPick]);
  const body = { id: text.assetId, content: text.content, textType: text.textType, images: {}, clips, quoted: text.quoted, terms: text.terms };
  return (
    <section className={own.text}>
      {text.label && <h2 className="label">{text.label}</h2>}
      <div ref={box} className="relative">
        <BlogText body={body} pick={selecting ? null : pick} onTapLine={canClip ? tapLine : undefined} />
        {pick && (
          <ClipForm
            body={body}
            pick={pick}
            box={box}
            note={note}
            onNote={setNote}
            byTouch={pointer.current !== "mouse"}
            onClose={() => setPick(null)}
            onFailed={() => {}}
            onSaved={(clip) => {
              oweRefresh();
              onChanged(1);
              // 保存を待つ間に、選び直した・書き足した分は消さない
              setNote((n) => (n.trim() === clip.note ? "" : n));
              setPick((p) => (p === pick ? null : p));
              setClips((c) => [...c, clip]);
              say({
                text: "クリップを残しました",
                action: {
                  label: "元に戻す",
                  run: async () => {
                    const r = await write({ kind: "unclip", ids: [clip.id] });
                    if (!r.ok) return say({ text: "元に戻せませんでした" });
                    onChanged(-1);
                    setClips((c) => c.filter((x) => x.id !== clip.id));
                    say({ text: "クリップを取り消しました" });
                  },
                },
              });
            }}
          />
        )}
      </div>
      <LooseClips clips={clips.filter((c) => c.start < 0)} />
    </section>
  );
}
