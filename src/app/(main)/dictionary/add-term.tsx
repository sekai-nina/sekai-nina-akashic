"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { DICTIONARY_SOURCE_LABELS, type DictionarySource } from "@/lib/dictionary/text";
import type { TermPreview } from "@/lib/domain/dictionary";
import { formatDate } from "@/lib/utils";
import { addTermAction, previewTermAction } from "./actions";
import { Highlight } from "./candidate-review";
import { MonthlyBars } from "./monthly-bars";

const CANDIDATE_STATUS_LABELS: Record<string, string> = { pending: "候補", later: "あとで", dismissed: "外した候補", adopted: "採った候補" };

/**
 * 候補に出ていない語を足す。打った語をその場で本人のブログ・トークで数え、回数・はじめて・月ごと・使っているところを見せる。
 * 0 回なら足せない (辞典は本人が使った語だけ)。もう項目・候補にある語はそちらへ案内する。動画の字幕は数えない
 */
export function AddTerm({ canEdit }: { canEdit: boolean }) {
  const router = useRouter();
  const [term, setTerm] = useState("");
  const [preview, setPreview] = useState<TermPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const look = () =>
    startTransition(async () => {
      setError(null);
      const res = await previewTermAction(term);
      if (!res.ok) {
        setPreview(null);
        return setError(res.error);
      }
      setPreview(res.preview);
    });

  const add = () =>
    startTransition(async () => {
      if (!preview) return;
      const res = await addTermAction(preview.term);
      if (!res.ok) return setError(res.error);
      router.push(`/dictionary/${res.entryId}`);
    });

  return (
    <>
      <form
        className="ml-auto flex gap-2 max-md:w-full"
        onSubmit={(e) => {
          e.preventDefault();
          look();
        }}
      >
        <input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="候補に無い語を足す (記号・言い回しも)"
          className="w-64 min-w-0 max-md:flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-teal-500 focus:outline-none"
        />
        <button type="submit" disabled={pending || !term.trim()} className="shrink-0 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          {pending && !preview ? "数えています…" : "本人の文で調べる"}
        </button>
      </form>

      {(preview || error) && (
        <div className="order-last w-full rounded-lg border border-slate-200 bg-white p-4 text-sm">
          {error && <p className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{error}</p>}
          {preview && <Preview p={preview} canEdit={canEdit} pending={pending} onAdd={add} onClose={() => setPreview(null)} />}
        </div>
      )}
    </>
  );
}

function Preview({ p, canEdit, pending, onAdd, onClose }: { p: TermPreview; canEdit: boolean; pending: boolean; onAdd: () => void; onClose: () => void }) {
  const head = (
    <div className="flex flex-wrap items-baseline gap-3">
      <span className="break-all text-2xl font-bold text-slate-900">{p.term}</span>
      <span className="text-xs text-slate-500">本人のブログ・トークから数えました (動画の字幕は数えません)</span>
      <button type="button" onClick={onClose} className="ml-auto text-xs text-slate-400 hover:text-slate-600">
        閉じる
      </button>
    </div>
  );

  if (p.entryId)
    return (
      <div className="space-y-2">
        {head}
        <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sky-800">
          「{p.term}」はもう項目にあります →{" "}
          <Link href={`/dictionary/${p.entryId}`} className="underline">
            項目を開く
          </Link>
        </p>
      </div>
    );

  if (p.total === 0)
    return (
      <div className="space-y-2">
        {head}
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
          <b>「{p.term}」は Akashic の文 (ブログ・トーク) には見つかりませんでした</b> (0 回)。動画など文字になっていないところで使っていれば、項目にしてから使用例を手で足せます。表記ゆれなら、表記を変えて調べ直してください。
        </p>
        {canEdit && (
          <button type="button" onClick={onAdd} disabled={pending} className="rounded-full bg-teal-600 px-4 py-2 font-medium text-white hover:bg-teal-700 disabled:opacity-50">
            {pending ? "作っています…" : p.candidate ? "この候補を採る" : "項目にする"}
          </button>
        )}
      </div>
    );

  return (
    <div className="space-y-3">
      {head}
      {p.candidate && (
        <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sky-800">
          「{p.term}」は{CANDIDATE_STATUS_LABELS[p.candidate.status]}にあります。「この候補を採る」で候補を採ったのと同じ項目になります
        </p>
      )}
      <dl className="grid gap-3 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">本人が使った回数</dt>
          <dd className="text-lg font-bold tabular-nums">{p.total} 回</dd>
          <dd className="text-xs text-slate-500 tabular-nums">
            {(Object.entries(p.bySource) as [DictionarySource, number][]).map(([s, n]) => `${DICTIONARY_SOURCE_LABELS[s]} ${n}`).join(" / ")}・{p.docCount} 投稿
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">はじめて</dt>
          <dd className="font-medium">{p.first?.at ? formatDate(p.first.at) : "—"}</dd>
          {p.first && <dd className="text-xs text-slate-500">{DICTIONARY_SOURCE_LABELS[p.first.src]}</dd>}
        </div>
        <div>
          <dt className="mb-1 text-xs text-slate-500">月ごと</dt>
          <MonthlyBars monthly={p.monthly} height={40} />
        </div>
      </dl>
      <div>
        <h3 className="mb-1 text-xs font-medium text-slate-500">使っているところ (はじめて・まんなか・さいご)</h3>
        <ul className="space-y-2">
          {p.examples.map((e, i) => (
            <li key={i} className="rounded border border-slate-100 bg-slate-50 p-2">
              <div className="mb-0.5 flex flex-wrap gap-2 text-xs text-slate-500">
                <span>{e.at ? formatDate(e.at) : "日付なし"}</span>
                <span>{DICTIONARY_SOURCE_LABELS[e.src]}</span>
                <Link href={`/assets/${e.assetId}`} className="truncate text-teal-700 hover:underline">
                  {e.title}
                </Link>
              </div>
              <Highlight text={e.text} term={p.term} />
            </li>
          ))}
        </ul>
      </div>
      {canEdit && (
        <button type="button" onClick={onAdd} disabled={pending} className="rounded-full bg-teal-600 px-4 py-2 font-medium text-white hover:bg-teal-700 disabled:opacity-50">
          {pending ? "作っています…" : p.candidate ? "この候補を採る" : "項目にする"}
        </button>
      )}
    </div>
  );
}
