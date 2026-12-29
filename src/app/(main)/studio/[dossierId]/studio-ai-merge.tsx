"use client";

import { useState, useTransition } from "react";
import { ArrowLeftToLine, PenLine, Sparkles } from "lucide-react";
import type { MergeProposal } from "@/lib/domain/article-generate";
import { proposeMergeAction, restoreDossierExclusionsAction } from "@/app/(main)/dossiers/[id]/article/actions";
import { TalkCopyAlert, TalkCopyText } from "@/components/talk-copy";
import { useStudio } from "../studio-context";

/**
 * 作業台の「AI に組み込ませる」(#275 の作業台版、合意 4)。
 *
 * 案はここでは保存しない。「エディタに差し込む」で本文に入れ、人が直してエディタの「保存」で
 * `saveMergeAction` に送る (保存処理はエディタが持つ)。差し込めるのはエディタに未保存の変更が無いときだけ
 * (案は DB の本文を基に組み立てるので、手元の変更と混ざらないように)
 */
export function StudioAiMerge({ dossierId, articleId }: { dossierId: string; articleId: string }) {
  const studio = useStudio();
  const editor = studio?.editor ?? null;
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [proposal, setProposal] = useState<MergeProposal | null>(null);
  const [excluded, setExcluded] = useState<{ key: string; label: string }[]>([]);
  const blocked = !editor || editor.changed || editor.saving || editor.merging;

  function propose(manual: boolean) {
    setMsg(manual ? "読み込んでいます…" : "AI が組み込んでいます…（1〜2 分かかります）");
    startTransition(async () => {
      const res = await proposeMergeAction(dossierId, articleId, manual).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
        excluded: undefined,
      }));
      if (!res.ok) {
        setProposal(null);
        setMsg(`エラー: ${res.error}`);
        if (res.excluded) setExcluded(res.excluded);
        return;
      }
      setProposal(res.proposal);
      setExcluded(res.proposal.excluded);
      if (res.proposal.talkCopies.length > 0) {
        // 差し込めない理由は案の下に出す
        setMsg(null);
        return;
      }
      setMsg(
        manual
          ? "「エディタに差し込む」で本文を開き、素材を見ながら書き足してください。使う素材は ^[n] で付けます"
          : res.proposal.mechanicalOnly
            ? "画像・トークの行を機械で足しました（AI は使っていません）。差し込んで確かめてください"
            : res.proposal.changedLines.length === 0
              ? "AI は本文に足すことが無いと判断しました。差し込んで手で書き足すか、そのまま保存すると素材は今後足さないになります"
              : `AI が ${res.proposal.changedLines.length} 行を足しました。差し込んで、素材と見比べて直してから保存してください`
      );
    });
  }

  function insert() {
    if (!proposal || proposal.talkCopies.length > 0) return;
    const ok = studio?.apiRef.current?.startMerge({
      body: proposal.body,
      digest: proposal.digest,
      newSourceNos: proposal.newSources.filter((s) => !s.existing).map((s) => s.sourceNo),
    });
    if (!ok) {
      setMsg("本文に保存していない変更があります。先に保存してから差し込んでください");
      return;
    }
    setMsg("エディタに差し込みました。直してから「AI の組み込みを保存」を押してください");
    studio?.showPane("body");
  }

  function restore(key: string) {
    setMsg("戻しています…");
    startTransition(async () => {
      const res = await restoreDossierExclusionsAction(dossierId, articleId, [key]).catch((e: unknown) => ({
        ok: false as const,
        error: e instanceof Error ? e.message : "通信に失敗しました",
      }));
      if (!res.ok) {
        setMsg(`エラー: ${res.error}`);
        return;
      }
      setExcluded((list) => list.filter((e) => e.key !== key));
      setProposal(null);
      setMsg("戻しました。もう一度組み込ませると候補に入ります");
    });
  }

  // 足す行は 1 行ずつ出すので、行をまたぐ重なりは行ごとに分けて印を付ける
  const lineCopies = (proposal?.talkCopies ?? []).flatMap((c) =>
    c.text.split("\n").flatMap((t) => (t.trim().length >= 4 ? [{ ...c, text: t }] : []))
  );
  const lines = proposal ? proposal.body.split("\n") : [];
  const added = proposal ? proposal.changedLines.map((i) => lines[i]).filter((l) => l && l.trim()) : [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => propose(false)}
          disabled={pending || !!editor?.merging}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-indigo-600 text-white text-xs hover:bg-indigo-700 disabled:opacity-50"
        >
          <Sparkles size={12} /> {proposal?.ai ? "もう一度 AI に組み込ませる" : "AI に組み込ませる"}
        </button>
        <button
          type="button"
          onClick={() => propose(true)}
          disabled={pending || !!editor?.merging}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-full border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <PenLine size={12} /> 手で書く
        </button>
      </div>
      {!proposal && (
        <p className="text-[0.72rem] text-slate-500">
          企画に新しく入れた素材を、AI が今の本文に書き足す案を作ります（既存の文は変えません。1 回数十円）。案はエディタに差し込んでから保存します
        </p>
      )}
      {msg && (
        <p role="status" className="text-xs text-slate-600">
          {msg}
        </p>
      )}

      {proposal && (
        <div className="space-y-2">
          {proposal.ai && (
            <p className="text-[0.72rem] text-slate-500">
              AI ({proposal.ai.model}){proposal.ai.costUsd != null ? ` 約 $${proposal.ai.costUsd.toFixed(3)}` : ""}
            </p>
          )}
          {added.length > 0 && (
            <div>
              <div className="text-[0.72rem] font-medium text-slate-600 mb-1">足す行</div>
              <div className="max-h-48 overflow-auto rounded-md border border-emerald-200 bg-emerald-50 p-2 font-mono text-[0.72rem] leading-relaxed text-emerald-900 space-y-1">
                {added.map((l, i) => (
                  <div key={i} className="whitespace-pre-wrap break-all">
                    + <TalkCopyText text={l} copies={lineCopies} />
                  </div>
                ))}
              </div>
            </div>
          )}
          {proposal.newSources.length > 0 && (
            <details className="rounded-md border border-slate-200 bg-slate-50 p-2">
              <summary className="cursor-pointer text-[0.72rem] text-slate-600">新しい素材 {proposal.newSources.length} 件</summary>
              <div className="mt-2 max-h-64 overflow-auto space-y-2">
                {proposal.newSources.map((s) => (
                  <pre key={s.sourceNo} className="whitespace-pre-wrap break-all text-[0.72rem] leading-relaxed text-slate-700">
                    {s.material || `^[${s.sourceNo}] ${s.label}`}
                  </pre>
                ))}
              </div>
            </details>
          )}
          {proposal.talkCopies.length > 0 && (
            <TalkCopyAlert count={proposal.talkCopies.length} next="もう一度 AI に組み込ませるか、「手で書く」で書いてください" />
          )}
          <button
            type="button"
            onClick={insert}
            disabled={pending || blocked || proposal.talkCopies.length > 0}
            className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-slate-900 text-white text-xs hover:bg-slate-800 disabled:opacity-50"
          >
            <ArrowLeftToLine size={12} /> エディタに差し込む
          </button>
          {editor?.changed && !editor.merging && (
            <p className="text-[0.72rem] text-amber-700">本文に保存していない変更があります。先に保存してください</p>
          )}
          <p className="text-[0.72rem] text-slate-400">
            保存すると、本文で ^[n] を使った新しい出典だけが記事に入り、使わなかったものは今後足さないになります
          </p>
        </div>
      )}

      {excluded.length > 0 && (
        <details className="rounded-md border border-slate-200 p-2">
          <summary className="cursor-pointer text-[0.72rem] text-slate-600">今後足さないもの {excluded.length} 件</summary>
          <ul className="mt-1 divide-y divide-slate-100">
            {excluded.map((e) => (
              <li key={e.key} className="flex items-start gap-2 py-1.5">
                <span className="flex-1 break-all text-[0.72rem] text-slate-500 line-through">{e.label}</span>
                <button
                  type="button"
                  onClick={() => restore(e.key)}
                  disabled={pending}
                  className="shrink-0 h-6 px-2 rounded-full border border-slate-200 text-[0.72rem] text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  戻す
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * エディタに未保存の変更があるあいだ、DB の本文を基に保存する部品 (差分の確認 → 保存) を隠す。
 * 外さずに隠す (プレビューの結果を保つ)
 */
export function StudioUnsavedGuard({ children }: { children: React.ReactNode }) {
  const editor = useStudio()?.editor ?? null;
  const blocked = !!editor && (editor.changed || editor.merging);
  return (
    <>
      {blocked && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
          本文に保存していない変更があります。先に保存してから差分を確認してください（保存は本文の上のボタン）
        </p>
      )}
      <div className={blocked ? "hidden" : undefined}>{children}</div>
    </>
  );
}
