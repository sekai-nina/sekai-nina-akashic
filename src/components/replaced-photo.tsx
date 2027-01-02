import Link from "next/link";
import { cn } from "@/lib/utils";

/** 公式で差し替わった写真に重ねる小さい印 (docs/look-back-design.md の「公開後に変わったブログ」) */
export function ReplacedBadge({ className }: { className?: string }) {
  return <span className={cn("pointer-events-none whitespace-nowrap rounded-full bg-slate-950/75 px-1.5 py-1 text-[0.72rem] font-semibold leading-none text-white", className)}>前の写真</span>;
}

/** 前の写真を使っている所で、差し替わったことだけを知らせる (写真は勝手に替えない) */
export function ReplacedNote({ now, className }: { now: string; className?: string }) {
  return (
    <p className={cn("text-xs text-slate-600", className)}>
      公式では差し替わっています{" "}
      <Link href={`/assets/${now}`} prefetch={false} className="section-link whitespace-nowrap">
        今の写真を見る
      </Link>
    </p>
  );
}
