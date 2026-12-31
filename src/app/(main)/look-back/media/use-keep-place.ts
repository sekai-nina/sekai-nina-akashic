"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { rememberWatched } from "../../watch/last-watched";

/** 今の動画と位置 (秒)。`nearlyDone` は、ここで離れたら見終わったとみなす所 */
export interface Place { id: string; at: number; nearlyDone: boolean }

/** これより動いていなければ残さない (秒)。クリップの時刻から開いてすぐ閉じても、前の続きは消えない */
const MOVED = 5;

/**
 * 離れる所を 1 回だけ残す (別の動画へ移る・画面を閉じる・裏に回す)。見ている間は、サーバーへ送らない。
 * `read` は今の所。分からなければ null (Drive の再生画面)
 */
export function useKeepPlace(read: () => Place | null, save: (id: string, r: { read: true } | { position: number }) => void) {
  const now = useRef({ read, save });
  now.current = { read, save };
  /** 動画ごとの、最後に残した (か、始めた・見終わった) 所 */
  const kept = useRef(new Map<string, number>());
  /** 終わりまで再生した */
  const ended = useRef(new Set<string>());
  /** 途中で「見た」を手で押した。外すまで、離れた所は残さない */
  const told = useRef(new Set<string>());

  const moved = (id: string, at: number) => Math.abs(at - (kept.current.get(id) ?? 0)) >= MOVED;

  /** この動画を `at` から見始める */
  const begin = useCallback((id: string, at: number) => {
    kept.current.set(id, at);
    ended.current.delete(id);
    told.current.delete(id);
  }, []);
  /** 終わりまで見た。同じ画面で頭から見直せば、また離れた所を残す */
  const finish = useCallback((id: string) => {
    const p = now.current.read();
    const at = p?.id === id ? p.at : 0;
    if (told.current.has(id) || (ended.current.has(id) && !moved(id, at))) return;
    ended.current.add(id);
    kept.current.set(id, at);
    rememberWatched(id, 0);
    now.current.save(id, { read: true });
  }, []);
  /** 「見た」を手で付けた・外した (保存は呼ぶ側) */
  const tell = useCallback((id: string, seen: boolean) => {
    if (seen) {
      told.current.add(id);
      rememberWatched(id, 0);
      return;
    }
    told.current.delete(id);
    ended.current.delete(id);
    kept.current.delete(id);
  }, []);
  /** 流れている間、この端末に控える */
  const remember = useCallback((id: string, at: number) => {
    if (!told.current.has(id) && (at === 0 || moved(id, at))) rememberWatched(id, at);
  }, []);
  const leave = useCallback(() => {
    const p = now.current.read();
    if (!p || told.current.has(p.id) || !moved(p.id, p.at)) return;
    if (p.nearlyDone) return finish(p.id);
    if (p.at < MOVED) return;
    kept.current.set(p.id, p.at);
    ended.current.delete(p.id);
    rememberWatched(p.id, p.at);
    now.current.save(p.id, { position: Math.floor(p.at) });
  }, [finish]);

  // 画面を離れるときは、再生画面が片付く前に読む (ふつうの effect では間に合わない)
  useLayoutEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && leave();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [leave]);
  return { begin, finish, tell, remember, leave };
}
