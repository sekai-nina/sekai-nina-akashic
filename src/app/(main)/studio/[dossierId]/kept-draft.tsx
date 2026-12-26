"use client";

import { useEffect, useState } from "react";
import { applyArticleNumbers } from "@/lib/article-workflow/assist";
import { footnoteRe } from "@/lib/articles/footnotes";
import type { AssistAdapter } from "./ai-assist";
import { creatingArticles, readDraft, removeDraft, templateSources, type SavedDraft } from "./draft-storage";

const BUTTON = "min-h-9 rounded-md border border-amber-300 bg-white px-3 font-semibold hover:bg-amber-100 disabled:opacity-50";

/**
 * 記事を作る前に書いていた本文が、エディタの無い画面に移って見えなくなるのを防ぐ。
 * (種類をミーグリ・言葉（ブログ）などに変えた・記事を別のところで作った)
 * 記事ができていれば (`adapter`)、出典の番号を直して本文の最後に入れられる
 */
export function KeptDraft({ dossierId, adapter, disabled }: { dossierId: string; adapter?: () => AssistAdapter; disabled?: boolean }) {
  const [draft, setDraft] = useState<SavedDraft | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = creatingArticles.has(dossierId) ? null : readDraft(dossierId);
    setDraft(d?.body.trim() ? d : null);
  }, [dossierId]);
  if (!draft) return note ? <p role="status" className="mb-2 text-xs text-emerald-700">{note}</p> : null;

  async function insert(d: SavedDraft) {
    if (!adapter) return;
    setBusy(true);
    setNote(null);
    try {
      const nos = new Set([...d.body.matchAll(footnoteRe())].map((m) => Number(m[1])));
      const known = [...templateSources(d.preview).map((s) => ({ no: s.sourceNo, assetId: s.assetId, label: s.label, url: s.url })), ...d.extras];
      const used = known.filter((s) => nos.has(s.no));
      const map = await adapter().resolve(used.map((s) => ({ no: s.no, assetId: s.assetId, label: s.label, url: s.url })));
      if (used.some((s) => !map.has(s.no))) throw new Error("出典を記事に足せませんでした");
      const text = applyArticleNumbers(d.body.trim(), map);
      const body = adapter().getBody();
      const end = body.trimEnd().length;
      if (!adapter().replace(end, end, `${end ? "\n\n" : ""}${text}`)) throw new Error("いまは入れられません");
      removeDraft(dossierId);
      setDraft(null);
      setNote("前に書いていた本文を、最後に入れました。場所を直してから保存してください");
    } catch {
      setNote("入れられませんでした。書いた本文はこの端末に残っています。もう一度押してください");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="前に書いていた本文" className="mb-3 space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <p>
        <span className="font-semibold">前に書いていた本文が、この端末に残っています。</span>
        {adapter ? "本文の最後に入れられます。" : "記事を作ると、本文に入れられます。"}
      </p>
      <details>
        <summary className="min-h-6 cursor-pointer">中身を見る</summary>
        <pre className="mt-1 max-h-60 select-text overflow-auto whitespace-pre-wrap break-words font-sans leading-relaxed text-slate-800">{draft.body}</pre>
      </details>
      <div className="flex flex-wrap gap-2">
        {adapter && (
          <button type="button" disabled={busy || disabled} onClick={() => void insert(draft)} className={BUTTON}>
            本文の最後に入れる
          </button>
        )}
        <button type="button" onClick={() => navigator.clipboard.writeText(draft.body).then(() => setNote("コピーしました"), () => setNote("コピーできませんでした"))} className={BUTTON}>
          コピー
        </button>
        {asking ? (
          <>
            <button
              type="button"
              onClick={() => {
                removeDraft(dossierId);
                setDraft(null);
                setNote(null);
              }}
              className={BUTTON}
            >
              本当に消す
            </button>
            <button type="button" onClick={() => setAsking(false)} className="min-h-9 px-2">
              やめる
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setAsking(true)} className="min-h-9 px-2">
            消す
          </button>
        )}
      </div>
      {note && <p role="status">{note}</p>}
    </section>
  );
}
