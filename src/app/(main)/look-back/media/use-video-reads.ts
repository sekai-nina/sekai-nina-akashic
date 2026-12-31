"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { NO_VIDEO_MARK, type VideoMark } from "@/lib/watch/marks";
import { noteMark, noteVideo, settleMarks, useReads, withVideoReads } from "../read-store";
import type { Toast } from "../toast";

/** 見終わった (`read`)・見たのを外す (`unread`)・途中の時刻 (`position`) のどれか */
interface VideoRead { read?: boolean; unread?: boolean; position?: number }

/**
 * 動画の「見た」と続きの時刻 (本人だけ)。番組とライブの画面で同じものを使う。
 * クリップか印を保存していたら、画面を離れるときに 1 回だけ、手元に残ったほかの画面を新しくする
 */
export function useVideoReads(saved: Record<string, VideoMark>, { via, say }: { via: string; say: (t: Toast) => void }) {
  const router = useRouter();
  const { videos, marks: chosen } = useReads();
  const marks = useMemo(() => withVideoReads(saved, { videos, marks: chosen }), [saved, videos, chosen]);
  const latest = useRef(marks);
  latest.current = marks;

  const save = useCallback(
    (id: string, { read = false, unread = false, position = 0 }: VideoRead) => {
      const before = latest.current[id] ?? NO_VIDEO_MARK;
      const undo = noteVideo(id, { readAt: read ? new Date().toISOString() : unread ? null : before.readAt, position: read ? 0 : position });
      void fetch("/api/look-back/read", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shelf: "video", itemKey: id, read, unread, position, via }),
      })
        .then((r) => r.ok)
        .catch(() => false)
        .then((ok) => {
          if (ok || document.visibilityState === "hidden") return;
          undo();
          say({ text: "見た記録を保存できませんでした" });
        });
    },
    [via, say]
  );

  const wrote = useRef(false);
  const onWrote = useCallback(() => {
    wrote.current = true;
  }, []);
  const noteDone = useCallback((id: string, viewpointId: string, done: boolean) => {
    wrote.current = true;
    noteMark(id, viewpointId, done);
  }, []);
  useEffect(
    () => () => {
      if (!wrote.current) return;
      wrote.current = false;
      settleMarks();
      router.refresh();
    },
    [router]
  );
  return { marks, save, noteDone, onWrote };
}
