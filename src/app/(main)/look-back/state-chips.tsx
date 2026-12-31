import styles from "./look-back.module.css";

/** 絞り込みのボタンの並び。ブログ・トーク・動画で同じものを使う */
export function StateChips<S extends string>({ choices, state, onPick }: { choices: { value: S; label: string }[]; state: S; onPick: (state: S) => void }) {
  return (
    <div className={styles.chips} role="group" aria-label="絞り込み">
      {choices.map((c) => (
        <button key={c.value} type="button" className="chip" aria-pressed={state === c.value} onClick={() => onPick(c.value)}>
          {c.label}
        </button>
      ))}
    </div>
  );
}
