"use client";

import { useState, useTransition } from "react";
import { Wand2 } from "lucide-react";
import type { ApplyExcerptInput, BlogExcerptProposals } from "@/lib/meetgreet/types";
import { PickCount, PickRow } from "../pick-image";
import { WORKFLOW_OWNER_NOUN, type WorkflowOwnerKind } from "./owner";

export type ProposeExcerptsResult = { ok: true; blogs: BlogExcerptProposals[] } | { ok: false; error: string };
export type ApplyExcerptsResult = { ok: true; added: number; skipped: number } | { ok: false; error: string };

/**
 * 「本人の感想」の抜粋提案 (ミーグリ / ライブで共用)。ボタンを押すと LLM がブログ本文から
 * 候補を出し、選んだものをドシエに抜粋付きアイテムとして入れる。
 * 細かい範囲の調整はドシエ側の範囲選択 UI で行う。器ごとの Server Action は props で受ける
 */
export function ExcerptStep({
  kind,
  onPropose,
  onApply,
}: {
  kind: WorkflowOwnerKind;
  onPropose: () => Promise<ProposeExcerptsResult>;
  onApply: (inputs: ApplyExcerptInput[]) => Promise<ApplyExcerptsResult>;
}) {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [blogs, setBlogs] = useState<BlogExcerptProposals[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const keyOf = (assetId: string, start: number, end: number) => `${assetId}:${start}:${end}`;

  function propose() {
    setMsg("ブログ本文を読んでいます…");
    startTransition(async () => {
      // 長く待たせる処理なので、通信ごと落ちたときに固まったままにしない
      const res = await onPropose().catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      setBlogs(res.blogs);
      const total = res.blogs.reduce((n, b) => n + b.proposals.length, 0);
      // 提案は既定で全部選ぶ (人は外すだけで済む)
      setPicked(
        new Set(
          res.blogs.flatMap((b) => b.proposals.map((p) => keyOf(b.assetId, p.start, p.end)))
        )
      );
      setMsg(
        total === 0
          ? res.blogs.length === 0
            ? "企画に本人のブログ本文がありません（先に素材を反映してください）"
            : `この${WORKFLOW_OWNER_NOUN[kind]}について書かれた部分は見つかりませんでした`
          : `${total} 件の候補が見つかりました`
      );
    });
  }

  function apply() {
    if (!blogs) return;
    const inputs = blogs.flatMap((b) =>
      b.proposals
        .filter((p) => picked.has(keyOf(b.assetId, p.start, p.end)))
        .map((p) => ({ assetId: b.assetId, start: p.start, end: p.end }))
    );
    if (inputs.length === 0) {
      setMsg("抜粋を選んでいません");
      return;
    }
    setMsg("反映中…");
    startTransition(async () => {
      const res = await onApply(inputs).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      setMsg(
        `${res.added} 件を企画に入れました${res.skipped > 0 ? ` (${res.skipped} 件は既にある範囲などで見送り)` : ""}`
      );
      // 入ったぶんだけ選択を外す。見送られたものは選び直せるよう候補は残す
      setPicked(new Set());
      if (res.skipped === 0) setBlogs(null);
    });
  }

  const total = blogs?.reduce((n, b) => n + b.proposals.length, 0) ?? 0;

  return (
    <div className="mt-3 border-t border-slate-100 pt-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={propose}
          disabled={pending}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-full border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <Wand2 size={12} /> 本人の感想の抜粋を提案
        </button>
        {msg && <span className="text-xs text-slate-500">{msg}</span>}
      </div>

      {blogs && total > 0 && (
        <div className="mt-3 space-y-3">
          <PickCount note="押して選ぶ・外す">
            選択中 {picked.size} / {total} 件
          </PickCount>
          {blogs
            .filter((b) => b.proposals.length > 0)
            .map((b) => (
              <div key={b.assetId} className="rounded-md border border-slate-200">
                <div className="px-3 py-2 bg-slate-50 text-sm font-medium text-slate-800 truncate">
                  {b.url ? (
                    <a href={b.url} target="_blank" rel="noreferrer" className="hover:underline">
                      {b.title}
                    </a>
                  ) : (
                    b.title
                  )}
                </div>
                <ul className="space-y-1 p-1">
                  {b.proposals.map((p) => {
                    const k = keyOf(b.assetId, p.start, p.end);
                    return (
                      <li key={k}>
                        <PickRow
                          on={picked.has(k)}
                          onToggle={() =>
                            setPicked((s) => {
                              const next = new Set(s);
                              if (next.has(k)) next.delete(k);
                              else next.add(k);
                              return next;
                            })
                          }
                        >
                          <span className="block whitespace-pre-wrap text-sm leading-6 text-slate-800">{p.text}</span>
                          {p.reason && <span className="mt-1 block text-[0.72rem] text-slate-500">{p.reason}</span>}
                        </PickRow>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={apply}
              disabled={pending || picked.size === 0}
              className="h-8 px-3 rounded-full bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
            >
              企画に入れる ({picked.size})
            </button>
            <span className="text-[0.72rem] text-slate-400">
              入れたあと、引用文は企画の画面で直せます
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
