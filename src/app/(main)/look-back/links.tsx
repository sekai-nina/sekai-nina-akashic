import Link from "next/link";
import styles from "./look-back.module.css";

export function LookBackLinks({ items }: { items: { href: string; name: string; note: string }[] }) {
  return (
    <ul className="border-t border-slate-200">
      {items.map((i) => (
        <li key={i.href}>
          <Link href={i.href} prefetch={false} className={styles.shortcut}>
            <span>
              <b className="block">{i.name}</b>
              <span className="meta">{i.note}</span>
            </span>
            <span aria-hidden>→</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
