"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { DICTIONARY_SOURCE_LABELS, type DictionarySource } from "@/lib/dictionary/text";
import type { CandidateRow } from "@/lib/domain/dictionary";
import { DICTIONARY_KIND_LABELS, formatDate } from "@/lib/utils";
import { adoptCandidateAction, setCandidateStatusAction } from "./actions";
import { MonthlyBars } from "./monthly-bars";

type Decision = "adopt" | "later" | "dismissed";

/**
 * 候補を 1 語ずつ確かめる。PC は左に一覧・右に根拠、スマホは 1 語のカードと下のボタン。
 * キー: J / K で移る、A 採る、L あとで、X 外す。決めた語は一覧から消えて次へ進む
 */
export function CandidateReview({ candidates, canEdit, tab }: { candidates: CandidateRow[]; canEdit: boolean; tab: "pending" | "later" }) {
  const [rows, setRows] = useState(candidates);
  const [index, setIndex] = useState(0);
  // ふぃたんのペーンで決めた語も一覧から消す・元に戻した語は出す
  const [given, setGiven] = useState(candidates);
  if (given !== candidates) {
    setGiven(candidates);
    setRows(candidates);
    // 開いている語が別の語にずれないように、位置を取り直す
    const at = candidates.findIndex((c) => c.id === rows[Math.min(index, rows.length - 1)]?.id);
    if (at >= 0) setIndex(at);
  }
  const [msg, setMsg] = useState<{ text: string; entryId?: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const cur = rows[Math.min(index, rows.length - 1)];

  const decide = useCallback(
    (d: Decision) => {
      if (!cur || !canEdit || pending) return;
      const target = cur;
      startTransition(async () => {
        let entryId: string | undefined;
        if (d === "adopt") {
          const res = await adoptCandidateAction(target.id);
          if (!res.ok) return setMsg({ text: `エラー: ${res.error}` });
          entryId = res.entryId;
        } else {
          const res = await setCandidateStatusAction(target.id, d);
          if (!res.ok) return setMsg({ text: `エラー: ${res.error}` });
        }
        setRows((rs) => rs.filter((r) => r.id !== target.id));
        setMsg(
          d === "adopt"
            ? { text: `「${target.term}」を項目にしました`, entryId }
            : { text: `「${target.term}」を${d === "later" ? "あとでにしました" : "外しました"}` },
        );
      });
    },
    [cur, canEdit, pending],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === "j") setIndex((i) => Math.min(i + 1, rows.length - 1));
      else if (k === "k") setIndex((i) => Math.max(i - 1, 0));
      else if (k === "a") decide("adopt");
      else if (k === "l" && tab !== "later") decide("later");
      else if (k === "x") decide("dismissed");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [decide, rows.length, tab]);

  if (!cur) {
    return (
      <div className="py-10 text-center text-sm text-slate-500">
        この画面の候補はすべて決めました。
        {msg?.entryId && (
          <Link href={`/dictionary/${msg.entryId}`} className="ml-2 text-teal-700 underline">
            さいごに採った項目を開く
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="pb-24 md:pb-0">
      {msg && (
        <div className="mb-3 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm text-teal-800">
          {msg.text}
          {msg.entryId && (
            <Link href={`/dictionary/${msg.entryId}`} className="ml-2 underline">
              意味を書く
            </Link>
          )}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <ol className="hidden lg:block max-h-[70vh] overflow-y-auto rounded-lg border border-slate-200 bg-white text-sm">
          {rows.map((r, i) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => setIndex(i)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${r.id === cur.id ? "bg-teal-50 text-teal-900" : "hover:bg-slate-50"}`}
              >
                <span className="w-6 text-right text-xs text-slate-400 tabular-nums">{i + 1}</span>
                <span className="truncate font-medium">{r.term}</span>
                <span className="ml-auto text-xs text-slate-500 tabular-nums">{r.count}</span>
              </button>
            </li>
          ))}
        </ol>

        <section className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 className="text-3xl font-bold text-slate-900 break-all">{cur.term}</h2>
            {cur.kind && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{DICTIONARY_KIND_LABELS[cur.kind]}</span>}
            <span className="text-xs text-slate-400 tabular-nums lg:hidden">
              {Math.min(index, rows.length - 1) + 1} / {rows.length}
            </span>
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Stat label="本人が使った回数" value={`${cur.count} 回`} sub={`${cur.docCount} 投稿`} />
            <Stat
              label="内訳"
              value={(Object.entries(cur.bySource) as [DictionarySource, number][])
                .map(([s, n]) => `${DICTIONARY_SOURCE_LABELS[s]} ${n}`)
                .join(" / ")}
            />
            <Stat label="はじめて" value={cur.firstAt ? formatDate(cur.firstAt) : "—"} />
            <Stat
              label="ほかのメンバー"
              value={cur.otherCount === 0 ? "使っていない" : `${cur.otherCount} 回`}
              sub={cur.otherMembers ? `${cur.otherMembers} 人` : undefined}
            />
          </dl>

          <div className="mt-4">
            <h3 className="mb-1 text-xs font-medium text-slate-500">月ごと</h3>
            <MonthlyBars monthly={cur.monthly} />
          </div>

          <div className="mt-4">
            <h3 className="mb-1 text-xs font-medium text-slate-500">使っているところ</h3>
            <ul className="space-y-2">
              {cur.examples.map((e, i) => (
                <li key={i} className="rounded border border-slate-100 bg-slate-50 p-2 text-sm">
                  <div className="mb-0.5 flex flex-wrap gap-2 text-xs text-slate-500">
                    <span>{e.at ? formatDate(e.at) : "日付なし"}</span>
                    <span>{DICTIONARY_SOURCE_LABELS[e.src]}</span>
                    <Link href={`/assets/${e.assetId}`} className="truncate text-teal-700 hover:underline">
                      {e.title}
                    </Link>
                  </div>
                  <Highlight text={e.text} term={cur.term} />
                </li>
              ))}
            </ul>
          </div>

          {canEdit && (
            <div className="fixed inset-x-0 bottom-[calc(3.25rem+env(safe-area-inset-bottom))] z-30 flex gap-2 border-t border-slate-200 bg-white/95 p-3 backdrop-blur md:static md:mt-5 md:border-0 md:bg-transparent md:p-0">
              <DecideButton onClick={() => decide("dismissed")} disabled={pending} className="border-slate-300 text-slate-700 hover:bg-slate-50" hint="X">
                外す
              </DecideButton>
              {tab !== "later" && (
                <DecideButton onClick={() => decide("later")} disabled={pending} className="border-slate-300 text-slate-700 hover:bg-slate-50" hint="L">
                  あとで
                </DecideButton>
              )}
              <DecideButton onClick={() => decide("adopt")} disabled={pending} className="border-teal-600 bg-teal-600 text-white hover:bg-teal-700" hint="A">
                採る
              </DecideButton>
            </div>
          )}
          <p className="mt-3 hidden text-xs text-slate-400 lg:block">J / K で移る・A 採る・L あとで・X 外す</p>
        </section>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="font-medium text-slate-900 tabular-nums">{value || "—"}</dd>
      {sub && <dd className="text-xs text-slate-500 tabular-nums">{sub}</dd>}
    </div>
  );
}

function DecideButton({ children, onClick, disabled, className, hint }: { children: React.ReactNode; onClick: () => void; disabled: boolean; className: string; hint: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`flex-1 rounded-full border px-4 py-2.5 text-sm font-medium disabled:opacity-50 md:flex-none ${className}`}>
      {children}
      <kbd className="ml-2 hidden text-[0.72rem] opacity-60 lg:inline">{hint}</kbd>
    </button>
  );
}

/** 文の中の語に印を付ける */
export function Highlight({ text, term, inline }: { text: string; term: string; inline?: boolean }) {
  const Tag = inline ? "span" : "p";
  const i = term ? text.indexOf(term) : -1;
  if (i < 0) return <Tag className="text-slate-800 break-all">{text}</Tag>;
  return (
    <Tag className="text-slate-800 break-all">
      {text.slice(0, i)}
      <mark className="rounded bg-amber-100 px-0.5 text-slate-900">{term}</mark>
      {text.slice(i + term.length)}
    </Tag>
  );
}
