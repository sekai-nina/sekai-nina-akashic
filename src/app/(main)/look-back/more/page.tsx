import { Suspense } from "react";
import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentViewpoint, listViewpoints } from "@/lib/domain/clip-viewpoints";
import { listMoreRows } from "@/lib/domain/look-back-more";
import { MORE_KINDS } from "@/lib/look-back/more";
import { LookBackTabs } from "../look-back-tabs";
import { MoreHome } from "./more-home";

export const metadata = { title: "ほかの素材を見返す" };

/** 雑誌・ラジオ・Instagram の新しいものと、写真・場面を探す画面への入口 (docs/look-back-design.md) */
export default async function LookBackMorePage() {
  const session = await auth();
  if (!session?.user) notFound();
  return (
    <div className="measure-page tap-scope">
      <LookBackTabs current="more" />
      <Suspense fallback={<Waiting />}>
        <More user={session.user} />
      </Suspense>
    </div>
  );
}

async function More({ user }: { user: { id: string; clearance: string; role: string } }) {
  const [viewpoints, rows] = await Promise.all([listViewpoints(user.clearance), listMoreRows(user, MORE_KINDS.map((k) => k.key))]);
  return (
    <MoreHome
      kinds={MORE_KINDS.map((kind) => ({ kind, rows: rows[kind.key] ?? [] })).filter((k) => k.rows.length > 0)}
      viewpoints={viewpoints}
      current={await currentViewpoint(viewpoints)}
      canMark={user.role !== "viewer"}
      canEditViewpoints={user.role === "admin"}
    />
  );
}

function Waiting() {
  return (
    <div className="animate-pulse" aria-label="読み込み中">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="space-y-2 border-b border-slate-200 py-3.5">
          <div className="h-4 w-2/3 rounded bg-slate-200" />
          <div className="h-3 w-1/4 rounded bg-slate-100" />
        </div>
      ))}
    </div>
  );
}
