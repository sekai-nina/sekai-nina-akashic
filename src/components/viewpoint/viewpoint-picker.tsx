"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { ChevronDown } from "lucide-react";
import { archiveViewpointAction, createViewpointAction, renameViewpointAction, type ViewpointResult } from "@/app/(main)/look-back/viewpoint-actions";
import type { Viewpoint } from "@/lib/look-back/blogs";
import { cn } from "@/lib/utils";
import styles from "./viewpoint.module.css";

/** 下の余白。スマホの読む画面は、下に前後のボタンの帯がある */
const EDGE = 80;

/**
 * 今の観点を 1 つ選ぶ。押すと下に開き、選ぶと閉じる。
 * `done` を渡すと、この素材でどの観点が済みかも並べて見せる (付けるのは今の観点だけ)
 */
export function ViewpointPicker({
  viewpoints,
  current,
  onChoose,
  canEdit,
  done,
  emptyLabel = "観点を選ぶ",
  allowNone = true,
}: {
  viewpoints: Viewpoint[];
  current: string | null;
  onChoose: (id: string | null) => void;
  /** 観点を足す・直す (admin) */
  canEdit: boolean;
  done?: (id: string) => boolean;
  emptyLabel?: string;
  allowNone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const active = viewpoints.filter((v) => !v.archived);
  const name = active.find((v) => v.id === current)?.name;

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setEditing(false);
    };
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      opener.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // 下に入らなければ上に開く。読み終わりの所は、いつも画面の下の方にある
  const panel = useRef<HTMLDivElement>(null);
  const [up, setUp] = useState(false);
  useLayoutEffect(() => {
    const p = panel.current;
    const main = p?.closest("main");
    if (!p || !main) return setUp(false);
    const o = opener.current!.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    setUp(o.bottom + p.offsetHeight + EDGE > m.bottom && o.top - p.offsetHeight - 16 > m.top);
  }, [open, editing]);

  const choose = (id: string | null) => {
    onChoose(id);
    setOpen(false);
    setEditing(false);
    opener.current?.focus();
  };

  if (active.length === 0 && !canEdit) return null;
  return (
    <div ref={box} className={styles.picker}>
      <button ref={opener} type="button" className={styles.opener} aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen((o) => !o)}>
        <span className={styles.key}>観点</span>
        <span className={styles.name}>{name ?? emptyLabel}</span>
        <ChevronDown size={16} strokeWidth={2} aria-hidden className={open ? "rotate-180" : undefined} />
      </button>
      {open && (
        <div ref={panel} id={panelId} className={cn(styles.panel, up && styles.up)}>
          {editing ? (
            <Editor viewpoints={viewpoints} onClose={() => setEditing(false)} />
          ) : (
            <>
              <ul>
                {active.map((v) => (
                  <li key={v.id}>
                    <button type="button" className={styles.option} aria-pressed={v.id === current} onClick={() => choose(v.id)}>
                      <span className={styles.radio} aria-hidden />
                      <span className={styles.optionName}>{v.name}</span>
                      {done && <span className={styles.state}>{done(v.id) ? "✓ 済み" : "まだ"}</span>}
                    </button>
                  </li>
                ))}
                {allowNone && (
                  <li>
                    <button type="button" className={styles.option} aria-pressed={!name} onClick={() => choose(null)}>
                      <span className={styles.radio} aria-hidden />
                      <span className={styles.optionName}>観点なし（ふつうに読む）</span>
                    </button>
                  </li>
                )}
              </ul>
              {canEdit && (
                <button type="button" className={styles.edit} onClick={() => setEditing(true)}>
                  観点を足す・直す
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Editor({ viewpoints, onClose }: { viewpoints: Viewpoint[]; onClose: () => void }) {
  const [name, setName] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (act: () => Promise<ViewpointResult>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await act().catch(() => ({ ok: false as const, error: "保存に失敗しました。もう一度押してください" }));
      if (!r.ok) setError(r.error);
      else after?.();
    });
  };
  const active = viewpoints.filter((v) => !v.archived);
  const archived = viewpoints.filter((v) => v.archived);

  return (
    <div className={styles.editor}>
      <form
        className={styles.line}
        onSubmit={(e) => {
          e.preventDefault();
          run(() => createViewpointAction(name), onClose);
        }}
      >
        <input className="input" aria-label="新しい観点の名前" placeholder="新しい観点（例: 名言）" maxLength={20} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn" disabled={pending || !name.trim()}>
          足す
        </button>
      </form>
      <ul>
        {active.map((v) => {
          const now = names[v.id] ?? v.name;
          const changed = now.trim() !== v.name && now.trim() !== "";
          return (
            <li key={v.id} className={styles.line}>
              <input className="input" aria-label={`「${v.name}」の名前`} maxLength={20} value={now} onChange={(e) => setNames((s) => ({ ...s, [v.id]: e.target.value }))} />
              {changed ? (
                <button type="button" className="btn-secondary" disabled={pending} onClick={() => run(() => renameViewpointAction(v.id, now))}>
                  直す
                </button>
              ) : (
                <button type="button" className="btn-secondary" disabled={pending} onClick={() => run(() => archiveViewpointAction(v.id, true))}>
                  使わない
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {archived.length > 0 && (
        <>
          <p className="label !mb-0">使わなくした観点</p>
          <ul>
            {archived.map((v) => (
              <li key={v.id} className={styles.line}>
                <span className={styles.optionName}>{v.name}</span>
                <button type="button" className="btn-secondary" disabled={pending} onClick={() => run(() => archiveViewpointAction(v.id, false))}>
                  また使う
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <p className="meta">使わなくしても、付けた「クリップし切った」は残ります。</p>
      <button type="button" className={styles.edit} onClick={onClose}>
        選ぶ画面に戻る
      </button>
    </div>
  );
}
