import { cn } from "@/lib/utils";
import styles from "./look-back.module.css";

/** 読み終わりの「次へ」。`title` は次の 1 件の題 (無ければ、この並びの終わり) */
export function NextButton({ label, title, onClick }: { label: string; title: string | null; onClick: () => void }) {
  return (
    <button type="button" className={cn("btn", styles.nextButton)} onClick={onClick}>
      <span className="min-w-0">
        {label}
        {title && <span className={styles.nextTitle}>{title}</span>}
      </span>
      {title && <span aria-hidden>→</span>}
    </button>
  );
}
