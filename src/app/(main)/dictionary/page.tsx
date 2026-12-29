import Link from "next/link";
import { notFound } from "next/navigation";
import { BookOpen } from "lucide-react";
import type { WordCandidateStatus } from "@prisma/client";
import { auth } from "@/lib/auth";
import { countCandidates, listCandidates, listEntries } from "@/lib/domain/dictionary";
import { DICTIONARY_KIND_LABELS, formatDate } from "@/lib/utils";
import { RebuildSiteButton } from "../discoveries/rebuild-site-button";
import { AddTerm } from "./add-term";
import { CandidateReview } from "./candidate-review";
import { RestoreButton } from "./restore-button";

type Tab = "pending" | "later" | "entries" | "dismissed";

const TABS: [Tab, string][] = [
  ["pending", "候補"],
  ["later", "あとで"],
  ["entries", "項目"],
  ["dismissed", "外した"],
];

/**
 * 坂井新奈辞典 (docs/nina-dictionary-design.md)。
 * - 候補: 週 1 回 sekai が本人のブログ・トークから出す「本人がよく使い、ほかのメンバーはあまり使わない語」。採る・あとで・外す
 * - 項目: 採った語。意味を書き、使用例を選び、「サイトに出す」にするとサイトの次のビルドで出る (「サイトを再ビルド」で頼める)
 * サイトに出すのは回数と時期とブログの使用例だけ。トークの文はここでしか見えない
 */
export default async function DictionaryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await auth();
  if (!session?.user) notFound();
  const canEdit = ["admin", "member"].includes(session.user.role);
  const clearance = session.user.clearance;
  const params = await searchParams;
  const tab: Tab = TABS.some(([t]) => t === params.tab) ? (params.tab as Tab) : "pending";

  const [counts, candidates, entries] = await Promise.all([
    countCandidates(clearance),
    tab === "pending" || tab === "later" || tab === "dismissed" ? listCandidates(clearance, tab as WordCandidateStatus) : Promise.resolve([]),
    tab === "entries" ? listEntries(clearance) : Promise.resolve([]),
  ]);
  const computedAt = candidates[0]?.computedAt;

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="max-md:sr-only text-2xl font-bold text-slate-900 flex items-center gap-2">
            <BookOpen className="h-6 w-6 text-teal-600" />
            坂井新奈辞典
          </h1>
          {canEdit && <RebuildSiteButton />}
        </div>
        <p className="text-sm text-slate-500 mt-1">
          本人のブログ・トークによく出て、ほかのメンバーはあまり使わない語を候補に出します (毎週月曜)。採った語は項目になり、意味を書いて
          「サイトに出す」にし、サイトを再ビルドすると載ります (約 6 分。何語か直してから最後に 1 回でよい)。サイトに出るのは回数・時期とブログの使用例だけで、トークの文は出ません。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm">
          {TABS.map(([t, label]) => {
            const n = counts[t];
            return (
              <Link
                key={t}
                href={`/dictionary?tab=${t}`}
                className={`px-3 py-1.5 rounded-md ${tab === t ? "bg-teal-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
              >
                {label}
                <span className="ml-1 tabular-nums opacity-80">{n}</span>
              </Link>
            );
          })}
        </div>
        {computedAt && tab !== "entries" && <span className="text-xs text-slate-500">候補を出した日 {formatDate(computedAt)}</span>}
        {/* 語を足す: 欄はこの行の右端、調べた結果は行の下いっぱいに出る */}
        {canEdit && <AddTerm canEdit={canEdit} />}
      </div>

      {(tab === "pending" || tab === "later") &&
        (candidates.length === 0 ? (
          <p className="text-sm text-slate-500 py-10 text-center">
            {tab === "pending" ? "確かめる候補はありません。次の候補出しは月曜です。" : "あとでにした候補はありません。"}
          </p>
        ) : (
          <CandidateReview key={tab} candidates={candidates} canEdit={canEdit} tab={tab} />
        ))}

      {tab === "dismissed" && (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {candidates.length === 0 && <li className="p-4 text-sm text-slate-500">外した候補はありません。</li>}
          {candidates.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-4 py-2 text-sm">
              <span className="font-medium text-slate-800">{c.term}</span>
              <span className="text-slate-500 tabular-nums">{c.count} 回</span>
              {canEdit && (
                <span className="ml-auto">
                  <RestoreButton id={c.id} />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {tab === "entries" && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">見出し語</th>
                <th className="px-3 py-2 font-medium">読み</th>
                <th className="px-3 py-2 font-medium">種類</th>
                <th className="px-3 py-2 font-medium text-right">回数</th>
                <th className="px-3 py-2 font-medium">はじめて</th>
                <th className="px-3 py-2 font-medium">状態</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                    まだ項目はありません。候補から「採る」と下書きができます。
                  </td>
                </tr>
              )}
              {entries.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2">
                    <Link href={`/dictionary/${e.id}`} className="font-medium text-teal-700 hover:underline">
                      {e.headword}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{e.reading}</td>
                  <td className="px-3 py-2 text-slate-600">{DICTIONARY_KIND_LABELS[e.kind]}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{e.total}</td>
                  <td className="px-3 py-2 text-slate-600">{e.firstAt ? formatDate(e.firstAt) : "—"}</td>
                  <td className="px-3 py-2">
                    {e.published ? (
                      <span className="rounded bg-teal-50 px-1.5 py-0.5 text-xs text-teal-700">サイトに出す</span>
                    ) : e.hasMeaning ? (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">出さない</span>
                    ) : (
                      <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-700">意味がまだ</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
