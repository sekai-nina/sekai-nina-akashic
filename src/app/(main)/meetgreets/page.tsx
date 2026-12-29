import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, Plus } from "lucide-react";
import { auth } from "@/lib/auth";
import { listMeetGreets, meetGreetTitle } from "@/lib/domain/meetgreets";
import { formatDate } from "@/lib/utils";
import { listSiteFeaturedReports } from "@/lib/domain/meetgreet-featured";
import { siteChangeOf } from "@/lib/site/change";
import { SavedRebuildPanel } from "../discoveries/rebuild-panel";
import { SiteReports } from "./site-reports";

/**
 * ミーグリ記事の作成ワークフロー (#106)。
 * 1 回のミーグリ = 1 行で、素材 (ドシエ) → レポ (X) → スケッチ → 記事 の進み具合を一覧する。
 */
export default async function MeetGreetsPage({ searchParams }: { searchParams: Promise<{ site?: string }> }) {
  const session = await auth();
  if (!session?.user) notFound();

  const canEdit = ["admin", "member"].includes(session.user.role);
  const [rows, siteReports, { site }] = await Promise.all([
    listMeetGreets(session.user),
    listSiteFeaturedReports(session.user),
    searchParams,
  ]);

  return (
    <div className="max-w-4xl mx-auto">
      <div className="flex flex-wrap items-start justify-between mb-6 gap-4">
        <div className="min-w-0 flex-1 basis-60">
          <h1 className="max-md:sr-only text-2xl font-bold text-slate-900">ミーグリ</h1>
          <p className="text-slate-500 text-sm mt-1">
            日付と形式から素材の企画と X レポ収集を自動で作り、記事まで持っていく
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/meetgreets/import"
            className="inline-flex items-center gap-1 h-9 px-3 rounded-md border border-slate-200 text-sm text-slate-700 hover:bg-slate-50"
          >
            <Download size={14} /> 過去の企画を取り込む
          </Link>
          <Link
            href="/meetgreets/new"
            className="inline-flex items-center gap-1 h-9 px-3 rounded-md bg-slate-900 text-white text-sm hover:bg-slate-800"
          >
            <Plus size={14} /> 新規作成
          </Link>
        </div>
      </div>

      {canEdit && (
        <div className="mb-6">
          <SavedRebuildPanel saved={siteChangeOf(site)} what="次回以降の回の日程・予告コーデと、各回の会場・盤・ペアの相手" />
        </div>
      )}

      <SiteReports reports={siteReports} />

      {rows.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-lg p-10 text-center text-sm text-slate-500">
          まだありません。「新規作成」から日付と形式を入れると企画と X レポ収集が用意されます。
          以前に手で作った企画があれば「過去の企画を取り込む」から拾えます。
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {rows.map((r) => {
            const items = r.dossier?.itemCount ?? 0;
            const keep = r.reports?.keep ?? 0;
            const total = r.reports?.total ?? 0;
            return (
              <Link
                key={r.id}
                href={`/meetgreets/${r.id}`}
                className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-4 px-4 py-3 hover:bg-slate-50"
              >
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">
                    {meetGreetTitle(r)}
                  </div>
                  <div className="text-xs text-slate-500 truncate mt-0.5">
                    {r.single || "シングル未設定"} · 作成 {formatDate(r.createdAt)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                  <Step label="素材" done={items > 0} detail={`${items}`} />
                  <Step label="レポ" done={keep > 0} detail={`${keep}/${total}`} />
                  <Step label="スケッチ" done={!!r.sketchKey} />
                  <Step
                    label="記事"
                    done={!!r.article && !r.needsSync}
                    detail={
                      r.article
                        ? r.needsSync
                          ? "要反映"
                          : r.article.dirty
                            ? "未 push"
                            : "push 済み"
                        : undefined
                    }
                  />
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Step({ label, done, detail }: { label: string; done: boolean; detail?: string }) {
  return (
    <span
      className={
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] " +
        (done
          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
          : "border-slate-200 bg-slate-50 text-slate-400")
      }
    >
      {label}
      {detail !== undefined && <span className="tabular-nums">{detail}</span>}
    </span>
  );
}
