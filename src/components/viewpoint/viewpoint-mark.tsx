"use client";

import { useState, useTransition } from "react";
import { Check } from "lucide-react";
import { setMaterialClipProgressAction } from "@/app/(main)/progress/material-actions";
import type { Viewpoint } from "@/lib/look-back/blogs";
import styles from "./viewpoint.module.css";
import { ViewpointPicker } from "./viewpoint-picker";

/**
 * 「今の観点ではクリップし切った」のボタン。見返す画面の終わりとアセット詳細で同じものを使う。
 * 付けられるのは今の観点だけ。ほかの観点の印は、観点を選ぶ所を開いたときに見える
 */
export function ViewpointMark({
  sourceKey,
  itemKey,
  viewpoints,
  current,
  onChoose,
  done,
  canMark,
  canEdit,
  allowNone,
  onMark,
  onFailed,
  save = setMaterialClipProgressAction,
}: {
  sourceKey: string;
  itemKey: string;
  viewpoints: Viewpoint[];
  current: string | null;
  onChoose: (id: string | null) => void;
  /** 済みの観点 → 付けた日時 */
  done: Record<string, string>;
  canMark: boolean;
  canEdit: boolean;
  allowNone?: boolean;
  /** 押したとき・保存できずに戻したとき */
  onMark?: (viewpointId: string, done: boolean) => void;
  onFailed?: () => void;
  /** 既定は、画面の描き直しが返る Server Action */
  save?: (sourceKey: string, itemKey: string, field: "done", value: boolean, viewpointId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}) {
  // 押したらすぐ替える。画面の描き直しが届いたら、保存された方に任せる
  const [mine, setMine] = useState<{ from: Record<string, string>; marks: Record<string, boolean> }>({ from: done, marks: {} });
  const marks = mine.from === done ? mine.marks : {};
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const isDone = (id: string) => marks[id] ?? !!done[id];
  const viewpoint = viewpoints.find((v) => v.id === current && !v.archived);

  const toggle = () => {
    if (!viewpoint) return;
    const next = !isDone(viewpoint.id);
    setError(null);
    setMine({ from: done, marks: { ...marks, [viewpoint.id]: next } });
    onMark?.(viewpoint.id, next);
    start(async () => {
      const r = await save(sourceKey, itemKey, "done", next, viewpoint.id).catch(() => ({ ok: false as const, error: "保存に失敗しました。もう一度押してください" }));
      if (r.ok) return;
      setError(r.error);
      setMine({ from: done, marks: { ...marks, [viewpoint.id]: !next } });
      onMark?.(viewpoint.id, !next);
      onFailed?.();
    });
  };

  return (
    <div className={styles.mark}>
      <ViewpointPicker viewpoints={viewpoints} current={current} onChoose={onChoose} canEdit={canEdit} done={isDone} allowNone={allowNone} />
      {viewpoint && (
        <button type="button" className={styles.toggle} aria-pressed={isDone(viewpoint.id)} disabled={pending || !canMark} onClick={toggle}>
          <span className={styles.check} aria-hidden>
            <Check size={15} strokeWidth={3} />
          </span>
          <span>「{viewpoint.name}」はクリップし切った</span>
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
