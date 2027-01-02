import { eraCaption, eraLabel, type PhotoSwap } from "@/lib/look-back/blog-versions";
import { cn } from "@/lib/utils";
import styles from "../../look-back.module.css";

/**
 * 差し替わった写真の下の「今の写真 | 前の写真」。本文の中に置くので、文字は DOM に入れずに CSS で `aria-label` を出す
 * (`locateSelection` は本文の箱の中の文字を数えて、選んだ範囲の位置を決めている)
 */
export function PhotoSwitch({ swap, era, date, atPublish, onChange }: { swap: PhotoSwap; era: number; date: string | null; atPublish: boolean; onChange: (era: number) => void }) {
  const eras = [swap.now, ...swap.past];
  return (
    <span className={styles.versions}>
      <span role="group" aria-label="写真の版" className={styles.versionTabs}>
        {eras.map((e, i) => (
          <button key={e.ids.join()} type="button" aria-pressed={i === era} aria-label={eraLabel(swap, i)} onClick={() => onChange(i)} />
        ))}
      </span>
      <span role="note" className={cn("meta", styles.versionNote)} aria-label={eraCaption(eras[era], date, atPublish)} />
    </span>
  );
}
