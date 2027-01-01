import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { StudioListTabs } from "@/components/studio-list-tabs";
import { ProgressTabs } from "./progress-tabs";

/** 作業台の「記事化」。まだ記事にしていないブログと番組の回。クリップがどこまで済んだかは「見返す」にある (docs/clip-progress-design.md) */
export default function ProgressLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="tap-scope measure-page">
      <StudioListTabs />
      <h1 className="text-2xl font-bold text-slate-900">作業台</h1>
      <ProgressTabs />
      {children}
      <p className="mt-6 rounded-lg border border-dashed border-slate-300 px-4 py-3 text-sm text-slate-500">
        クリップがどこまで済んだかは「見返す」に移りました。
        <Link href="/look-back" className="section-link">
          見返すを開く <ArrowRight size={14} aria-hidden className="ml-1" />
        </Link>
      </p>
    </div>
  );
}
