"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { WriteResult } from "@/lib/look-back/write";
import styles from "./look-back.module.css";
import { noteMark, oweRefresh, payRefresh } from "./read-store";
import type { Toast } from "./toast";

/**
 * 一覧の右の丸。開かずに「クリップし切った」を付け外しする。
 * 押した行は `kept` に入れ、「まだ」に絞っていても並びから消さない (続けて押せて、押し間違えても戻せる)。
 * 絞り込み (`clearKept`) か観点を替えたら並べ直す
 */
export function useListMarks(viewpoint: string, say: (t: Toast) => void) {
  const router = useRouter();
  const [marked, setMarked] = useState<{ viewpoint: string; ids: ReadonlySet<string> }>({ viewpoint, ids: NONE });
  const kept = marked.viewpoint === viewpoint ? marked.ids : NONE;
  /** 保存中の行。付ける・外すを続けて送ると、届く順が入れ替わることがあるので、終わるまで受け付けない */
  const saving = useRef(new Set<string>());
  useEffect(() => () => payRefresh(() => router.refresh()), [router]);
  const mark = useCallback(
    async (id: string, title: string, done: boolean, save: (viewpoint: string) => Promise<WriteResult>) => {
      if (saving.current.has(id)) return;
      saving.current.add(id);
      oweRefresh();
      setMarked((m) => ({ viewpoint, ids: new Set(m.viewpoint === viewpoint ? m.ids : NONE).add(id) }));
      noteMark(id, viewpoint, done);
      const r = await save(viewpoint);
      saving.current.delete(id);
      if (r.ok) return;
      noteMark(id, viewpoint, !done);
      say({ text: `「${title}」の印を保存できませんでした` });
    },
    [viewpoint, say]
  );
  return { kept, clearKept: useCallback(() => setMarked((m) => ({ ...m, ids: NONE })), []), mark };
}
const NONE: ReadonlySet<string> = new Set();

export function DoneCircle({ title, done, onToggle }: { title: string; done: boolean; onToggle: (done: boolean) => void }) {
  return (
    <button type="button" className={styles.circle} aria-pressed={done} aria-label={`「${title}」はクリップし切った`} onClick={() => onToggle(!done)}>
      <span className={styles.check} aria-hidden>
        <Check size={15} strokeWidth={3} />
      </span>
    </button>
  );
}

/** 丸の列の名前 */
export function CircleHead() {
  return (
    <p className={styles.circleHead} aria-hidden>
      クリップし切った
    </p>
  );
}
