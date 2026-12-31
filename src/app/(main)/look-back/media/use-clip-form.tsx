"use client";

import { useCallback, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { MediaClipView, MediaRange } from "@/lib/look-back/media-time";
import { MediaClipCard } from "./media-clip-card";
import { draftOf, type Clock, type TimeDraft } from "./times";
import type { useMediaClips } from "./use-media-clips";

/** 開いている欄。書いている間に次の動画へ進んでも、書き始めた動画 (`target`) のクリップのまま */
interface Form<T> { target: T; clip: MediaClipView | null; clock: Clock; draft: TimeDraft; /** 開いた時の時刻が無い */ blank: boolean; run: number }

/**
 * 動画を見ながらのクリップの欄。番組とライブの画面で同じものを使う。
 * 書きかけはここで持つ (閉じても、スマホの向きが変わって欄の置き場所が替わっても残る)
 */
export function useClipForm<T extends { id: string }>({ add, edit, remove }: Pick<ReturnType<typeof useMediaClips>, "add" | "edit" | "remove">) {
  const [form, setForm] = useState<Form<T> | null>(null);
  /** 新しく残すメモは動画ごと、直しているメモはクリップごと */
  const [memos, setMemos] = useState<Record<string, string>>({});
  const byTouch = useRef(false);
  const close = useCallback(() => setForm(null), []);

  const open = (target: T, clip: MediaClipView | null, range: MediaRange, clock: Clock) =>
    setForm((f) => ({ target, clip, clock, draft: draftOf(range, clock), blank: range.start === null, run: (f?.run ?? 0) + 1 }));

  const card = ({ hint, now }: { hint?: string; /** 今の時刻。分からない動画 (Drive) では渡さない */ now?: () => number | null }): ReactNode => {
    if (!form) return null;
    const { target, clip, run } = form;
    const key = clip?.id ?? target.id;
    /** 保存を待つ間に、開き直した・書き足した分は消さない */
    const settle = (note: string) => {
      setForm((f) => (f?.run === run ? null : f));
      setMemos(({ [key]: memo, ...rest }) => (memo === undefined || memo.trim() === note ? rest : { ...rest, [key]: memo }));
    };
    return (
      <MediaClipCard
        key={run}
        draft={form.draft}
        onDraft={(draft) => setForm((f) => (f?.run === run ? { ...f, draft } : f))}
        focusTime={form.blank}
        note={memos[key] ?? clip?.note ?? ""}
        onNote={(note) => setMemos((m) => ({ ...m, [key]: note }))}
        clock={form.clock}
        now={now}
        hint={hint}
        byTouch={byTouch.current}
        button={clip ? "直す" : "残す"}
        onClose={close}
        onSave={async (range, note) => {
          const bad = await (clip ? edit(target.id, clip, range, note) : add(target.id, range, note));
          if (!bad) settle(note);
          return bad;
        }}
        onRemove={
          clip && !clip.text
            ? async () => {
                const bad = await remove(target.id, clip);
                if (!bad) settle(memos[key]?.trim() ?? "");
                return bad;
              }
            : undefined
        }
      />
    );
  };

  /** 指で押したかを見る。画面のいちばん外に付ける */
  const onPointerDownCapture = (e: PointerEvent) => {
    byTouch.current = e.pointerType !== "mouse";
  };
  return { target: form?.target ?? null, open, close, card, onPointerDownCapture };
}
