"use client";

import { useEffect, useState } from "react";
import styles from "./look-back.module.css";

const TOAST_MS = 6000;

export interface Toast {
  text: string;
  action?: { label: string; run: () => void };
}

/** 画面の下に少しの間だけ出す知らせ。「元に戻す」を付けられる */
export function useToast() {
  const [toast, setToast] = useState<Toast | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(t);
  }, [toast]);
  const bar = toast && (
    <div className={styles.toast} role="status">
      <span>{toast.text}</span>
      {toast.action && (
        <button type="button" onClick={() => { setToast(null); toast.action!.run(); }}>
          {toast.action.label}
        </button>
      )}
    </div>
  );
  return [bar, setToast] as const;
}
