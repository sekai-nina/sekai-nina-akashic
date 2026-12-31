"use client";

import { useRef, useState } from "react";
import { byTime, type MediaClipView, type MediaRange } from "@/lib/look-back/media-time";
import { write } from "@/lib/look-back/write";
import type { Toast } from "../toast";

type Clips = Record<string, MediaClipView[]>;

/**
 * 動画ごとのクリップ。保存しても画面を描き直さない (再生を止めないため) ので、足した・直した分は手元で重ねる。
 * サーバーの描き直しが届いたら、そちらに任せる
 */
export function useMediaClips(saved: Clips, { say, onWrote, time }: { say: (t: Toast) => void; onWrote: () => void; /** 知らせに出す時刻 */ time: (assetId: string, range: MediaRange) => string }) {
  const [mine, setMine] = useState({ saved, clips: saved });
  const clips = mine.saved === saved ? mine.clips : saved;
  const latest = useRef(saved);
  latest.current = saved;
  const change = (assetId: string, by: (now: MediaClipView[]) => MediaClipView[]) =>
    setMine((m) => {
      const base = m.saved === latest.current ? m.clips : latest.current;
      return { saved: latest.current, clips: { ...base, [assetId]: by(base[assetId] ?? []).sort(byTime) } };
    });

  /** 残せなかったら理由を返す */
  const add = async (assetId: string, range: MediaRange, note: string, text?: string): Promise<string | null> => {
    const r = await write({ kind: "media", assetId, note, startSec: range.start, endSec: range.end });
    if (!r.ok) return r.error;
    onWrote();
    const clip: MediaClipView = { ...range, id: r.id!, note, text: "", at: new Date().toISOString(), editable: true };
    change(assetId, (now) => [...now.filter((c) => c.id !== clip.id), clip]);
    const when = time(assetId, range);
    say({
      text: text ?? (when ? `${when} をクリップしました` : "クリップを残しました"),
      action: {
        label: "元に戻す",
        run: async () => {
          const undone = await write({ kind: "unclip", ids: [clip.id] });
          if (!undone.ok) return say({ text: "元に戻せませんでした" });
          change(assetId, (now) => now.filter((c) => c.id !== clip.id));
          say({ text: "クリップを取り消しました" });
        },
      },
    });
    return null;
  };

  const edit = async (assetId: string, clip: MediaClipView, range: MediaRange, note: string): Promise<string | null> => {
    const r = await write({ kind: "media-edit", id: clip.id, note, startSec: range.start, endSec: range.end });
    if (!r.ok) return r.error;
    onWrote();
    change(assetId, (now) => now.map((c) => (c.id === clip.id ? { ...c, ...range, note } : c)));
    say({ text: "クリップを直しました" });
    return null;
  };

  const remove = async (assetId: string, clip: MediaClipView): Promise<string | null> => {
    const r = await write({ kind: "unclip", ids: [clip.id] });
    if (!r.ok) return r.error;
    onWrote();
    change(assetId, (now) => now.filter((c) => c.id !== clip.id));
    say({
      text: "クリップを消しました",
      action: {
        label: "元に戻す",
        run: async () => {
          const failed = await add(assetId, { start: clip.start, end: clip.end }, clip.note, "クリップを戻しました");
          if (failed) say({ text: "元に戻せませんでした" });
        },
      },
    });
    return null;
  };

  return { clips, add, edit, remove };
}
