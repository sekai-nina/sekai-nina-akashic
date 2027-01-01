"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import { rangeText } from "@/lib/look-back/media-time";
import type { Piece, TalkClipView } from "@/lib/look-back/talks";
import { write } from "@/lib/look-back/write";
import { ClipSheet } from "../../clip-sheet";
import { draftOf, PLAIN, readDraft, TimeFields, type TimeDraft } from "../../media/times";
import { oweRefresh } from "../../read-store";
import type { Toast } from "../../toast";

const KIND = { text: "文", image: "写真", video: "動画", audio: "声" } as const;

/**
 * はさみで選んで、1 つのクリップに残す。トークと、雑誌・ラジオ・Instagram を読む画面で同じものを使う。
 * 動画か声を 1 つだけ選んだときは、時刻も付けられる。1 つずつの要素には `data-id` を付けておく
 */
export function usePicks<P extends Piece>({ pieces, shown, box, say, onChanged }: {
  /** 読み込んだ全部。保存したクリップは、ここに書き足す */
  pieces: P[];
  /** いま並べているもの */
  shown: P[];
  box: RefObject<HTMLElement | null>;
  say: (t: Toast) => void;
  /** クリップが増えた (取り消したら減った) 数 */
  onChanged?: (by: number) => void;
}) {
  const [pick, setPick] = useState<string[]>([]);
  const [memo, setMemo] = useState("");
  const [changed, setChanged] = useState<Record<string, TalkClipView[]>>({});
  // 観点を足したときなどに返る描き直しには、保存した分が入っている
  useEffect(() => setChanged({}), [pieces]);
  const pointer = useRef("mouse");
  /** いま足した 1 つ。外したときは空にして、欄も画面も動かさない */
  const [added, setAdded] = useState<string | null>(null);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  /** 動画か声を 1 つだけ選んだときの時刻。再生していたら、選んだときの所を入れておく */
  const [times, setTimes] = useState<Record<string, TimeDraft>>({});
  const playedTo = useCallback((id: string) => {
    const el = box.current?.querySelector<HTMLMediaElement>(`[data-id="${CSS.escape(id)}"] :is(audio, video)`);
    return el && el.currentTime > 0 ? Math.floor(el.currentTime) : null;
  }, [box]);
  const onPick = useCallback((id: string) => {
    const on = pickRef.current.includes(id);
    setPick((p) => (on ? p.filter((x) => x !== id) : [...p, id]));
    if (!on) setTimes((t) => ({ ...t, [id]: draftOf({ start: playedTo(id), end: null }, PLAIN) }));
    setAdded(on ? null : id);
  }, [playedTo]);
  const clear = useCallback(() => setPick([]), []);
  const chosen = useMemo(() => shown.filter((m) => pick.includes(m.id)), [shown, pick]);
  const single = chosen.length === 1 && (chosen[0].kind === "video" || chosen[0].kind === "audio") ? chosen[0] : null;
  const draft = single && (times[single.id] ?? draftOf({ start: null, end: null }, PLAIN));
  /** 1 つ → その下に書くクリップ。まとめたものは、最後の 1 つの下にだけ書く */
  const clips = useMemo(() => {
    const of = (m: P) => changed[m.id] ?? m.clips;
    const last = new Map(shown.flatMap((m) => of(m).map((c) => [c.id, m.id] as const)));
    return new Map(shown.filter((m) => of(m).length > 0).map((m) => [m.id, of(m).filter((c) => last.get(c.id) === m.id)]));
  }, [shown, changed]);

  const keep = async (): Promise<string | null> => {
    const ids = chosen.map((m) => m.id);
    const note = memo.trim();
    const range = draft ? readDraft(draft, PLAIN) : { start: null, end: null };
    if (typeof range === "string") return range;
    const r = await write({ kind: "messages", assetIds: ids, note, startSec: range.start, endSec: range.end });
    if (!r.ok) return r.error;
    oweRefresh();
    onChanged?.(ids.length);
    const clip: TalkClipView = { id: r.clipGroupId ?? r.ids![0], size: ids.length, note, ...range };
    const change = (by: (now: TalkClipView[]) => TalkClipView[]) =>
      setChanged((c) => ({ ...c, ...Object.fromEntries(pieces.filter((m) => ids.includes(m.id)).map((m) => [m.id, by(c[m.id] ?? m.clips)])) }));
    change((now) => [...now, clip]);
    // 保存を待つ間に、選び直した・書き足した分は消さない
    setPick((p) => p.filter((id) => !ids.includes(id)));
    setMemo((v) => (v.trim() === note ? "" : v));
    say({
      text: ids.length > 1 ? `${ids.length}件を1つのクリップに残しました` : range.start !== null ? `${rangeText(range)} をクリップしました` : "クリップを残しました",
      action: {
        label: "元に戻す",
        run: async () => {
          const undone = await write({ kind: "unclip", ids: r.ids! });
          if (!undone.ok) return say({ text: "元に戻せませんでした" });
          onChanged?.(-ids.length);
          change((now) => now.filter((c) => c.id !== clip.id));
          say({ text: "クリップを取り消しました" });
        },
      },
    });
    return null;
  };

  const sheet = chosen.length > 0 && (
    <ClipSheet
      quote={chosen.map((m) => m.body || m.transcript || KIND[m.kind]).join(" / ")}
      box={box}
      picked={pick}
      note={memo}
      onNote={setMemo}
      byTouch={pointer.current !== "mouse"}
      button="残す"
      hint={chosen.length > 1 ? `${chosen.length}件を1つのクリップにします` : shown.length > 1 ? "続けてはさみを押すと、まとめて1つになります" : null}
      onClose={clear}
      onSave={keep}
    >
      {single && (
        <div className="mt-3">
          <TimeFields draft={draft!} onChange={(d) => setTimes((t) => ({ ...t, [single.id]: d }))} clock={PLAIN} now={single.src ? () => playedTo(single.id) : undefined} />
        </div>
      )}
    </ClipSheet>
  );
  return { pick, added, clips, onPick, clear, sheet, onPointerDownCapture: (e: PointerEvent) => void (pointer.current = e.pointerType) };
}
