"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { dropDraft, isRedirect, putDraft, readDrafts, type KeptDraft } from "@/lib/kept-draft";
import { addLeaveGuard, confirmLeave } from "@/lib/leave-guard";

const DELAY_MS = 500;
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** 保存の途中の画面。終わる前に同じ画面を開き直したら、結果を待ってから控えを見る (保存できた控えを「戻す」と出さない) */
const saving = new Map<string, Promise<unknown>>();

/** 離れると失うものがある間、中のリンクと「戻る」で聞く。null なら聞かない */
export function useLeaveConfirm(message: string | null) {
  useEffect(() => {
    if (!message) return;
    const off = addLeaveGuard(() => window.confirm(message));
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((a.target && a.target !== "_self") || a.origin !== location.origin || a.pathname === location.pathname) return;
      if (confirmLeave()) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("click", onClick, true);
    return () => {
      off();
      document.removeEventListener("click", onClick, true);
    };
  }, [message]);
}

/**
 * 書きかけを端末に控え、開き直したときに戻せるようにする。
 *
 * - 直すたびに控える。画面を離れるときは待たずに書く (本文のリンク・戻る・スワイプ・再読み込み)
 * - 保存できたら消す。失敗したら残す (`save` で包む)
 * - 再読み込みとタブを閉じる操作は、ブラウザの確認も出す。控えられなかったときは、中のリンクと「戻る」でも聞く
 */
export function useKeptDraft<T extends object>({
  storageKey,
  base,
  patch,
  isSaved,
}: {
  /** null = 控えない (直せない人の画面) */
  storageKey: string | null;
  /** 開いたときの保存済みの版 */
  base: string;
  /** 直した欄だけ。null = 直していない */
  patch: T | null;
  /** 控えの中身が、もう保存済みと同じか */
  isSaved: (patch: T) => boolean;
}) {
  const json = patch && storageKey ? JSON.stringify(patch) : null;
  const [id] = useState(newId);
  const [kept, setKept] = useState<"none" | "kept" | "failed">("none");
  const [offers, setOffers] = useState<KeptDraft<T>[]>([]);
  /** 保存できた中身。画面が替わるまでの間に、もう一度控えない・確認を出さない */
  const [done, setDone] = useState<string | null>(null);
  const doneRef = useRef<string | null>(null);
  const latest = useRef({ json, base, isSaved });
  latest.current = { json, base, isSaved };

  const flush = useCallback(() => {
    const { json: now, base: b } = latest.current;
    if (!storageKey || now === null || now === doneRef.current) return;
    setKept(putDraft(storageKey, { id, at: Date.now(), base: b, patch: JSON.parse(now) }) ? "kept" : "failed");
  }, [storageKey, id]);

  // 開いたとき: 前の控えを探す
  useEffect(() => {
    if (!storageKey) return;
    let alive = true;
    void Promise.resolve(saving.get(storageKey)).then(() => {
      if (!alive) return;
      const found = readDrafts<T>(storageKey).filter((d) => d.id !== id);
      for (const d of found) if (latest.current.isSaved(d.patch)) dropDraft(storageKey, d.id);
      setOffers(found.filter((d) => !latest.current.isSaved(d.patch)));
    });
    return () => {
      alive = false;
    };
  }, [storageKey, id]);

  // 直すたびに控える。元に戻したら消す
  useEffect(() => {
    if (!storageKey) return;
    if (json === null) {
      dropDraft(storageKey, id);
      setKept("none");
      doneRef.current = null;
      setDone(null);
      return;
    }
    const t = window.setTimeout(flush, DELAY_MS);
    return () => window.clearTimeout(t);
  }, [storageKey, id, json, flush]);

  // 離れるときは待たない。iPhone は beforeunload が来ないので pagehide / 非表示で書く
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, [flush]);

  const unsaved = json !== null && json !== done;
  useEffect(() => {
    if (!unsaved) return;
    const stop = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // 古い Chrome は preventDefault だけでは出ない
    };
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [unsaved]);

  useLeaveConfirm(unsaved && kept === "failed" ? "未保存の変更があります。この端末に控えられなかったので、離れると消えます。離れますか？" : null);

  /** 保存を包む。`ok` なら控えを消す。`redirect()` で終わる保存は、できたとみなす */
  const save = useCallback(
    <R,>(run: () => Promise<R>, ok: (r: R) => boolean): Promise<R> => {
      flush();
      const sent = latest.current.json;
      const finish = () => {
        doneRef.current = sent;
        setDone(sent);
        setKept("none");
        if (storageKey) dropDraft(storageKey, id);
        // 送っているあいだに書き足した分は、まだ保存されていない。消した控えに入っていたので、書き直す
        if (latest.current.json !== sent) flush();
      };
      const work = (async () => {
        try {
          const r = await run();
          if (ok(r)) finish();
          return r;
        } catch (e) {
          if (isRedirect(e)) finish();
          throw e;
        }
      })();
      if (storageKey) {
        const settled = work.then(
          () => {},
          () => {},
        );
        saving.set(storageKey, settled);
        void settled.then(() => saving.get(storageKey) === settled && saving.delete(storageKey));
      }
      return work;
    },
    [storageKey, id, flush],
  );

  const offer = offers[0] ?? null;
  const drop = (d: KeptDraft<T>) => {
    if (storageKey) dropDraft(storageKey, d.id);
  };
  return {
    /** いまの書きかけを、実際に控えられているか */
    kept: unsaved ? kept : "none",
    offer: offer && { ...offer, stale: offer.base !== null && offer.base !== base },
    /** 控えを画面に戻す。いま書いていた分は、入れ替わりに控えとして残す */
    take(apply: (patch: T) => void) {
      if (!offer || !storageKey) return;
      const now = json !== null && json !== doneRef.current ? { id: newId(), at: Date.now(), base, patch: JSON.parse(json) as T } : null;
      if (now && !putDraft(storageKey, now)) return;
      // 戻した分を自分の控えにしてから、前の控えを消す
      if (putDraft(storageKey, { id, at: Date.now(), base, patch: offer.patch })) drop(offer);
      apply(offer.patch);
      setOffers([...offers.slice(1), ...(now ? [now] : [])]);
    },
    discard() {
      if (!offer) return;
      drop(offer);
      setOffers(offers.slice(1));
    },
    save,
  };
}
